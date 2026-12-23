"""Re-record the public benchmark for the static Pages viewer, offline."""

import argparse
import json
import os
from pathlib import Path
from time import perf_counter

import torch

from .benchmark import DOCUMENTS, correct
from .neural import elapsed, load_pair

HERE = Path(__file__).resolve().parent


def record(device):
    report = json.loads((HERE / "results.json").read_text(encoding="utf-8"))
    docs = [text for pair in DOCUMENTS for text in pair]
    if docs != report["documents"]:
        raise ValueError("The benchmark must use the public fictional documents.")
    a, b = load_pair(device)
    models = [model.config._commit_hash for model in (a.model, b.model)]
    if models != [m["revision"] for m in report["models"]]:
        raise ValueError("Use the same model revisions as the benchmark.")
    a.capture("Warm up.")
    states, captures, reads = [], [], []
    for i, text in enumerate(docs):
        capture = {}

        def observe(event, **data):
            if event == "section":
                capture["regions"] = data["regions"]
            elif event == "encoded":
                capture["profile"] = [
                    [round(v, 6) for v in row] for row in data["profile"]
                ]
            elif event == "tokenized":
                capture["tokens"] = data["tokens"]

        start = perf_counter()
        state = a.capture(text, observe)
        capture["ms"] = elapsed(start)
        if len(state) != 1 or state[0].size != report["packet_bytes"][i]:
            raise ValueError("The recorded state layout changed.")
        captures.append(capture)
        states.append(state)

    for row in report["records"]:
        index, q = row["doc"], row["question"]
        read = {"doc": index, "question": q, "frames": [], "attention": []}

        def observe_answer(event, **data):
            if event == "attention":
                read["attention"].append(
                    [data["step"], [round(v, 6) for v in data["mass"]]]
                )
            elif event == "answer":
                read["frames"].append([elapsed(start), data["text"]])

        start = perf_counter()
        text, count = b.answer(states[index], q, observe_answer, limit=64)
        read["ms"] = elapsed(start)
        if text != row["transfer"] or count != row["tokens"]:
            raise ValueError(f"Answer changed for document {index}, {q!r}")
        read["correct"] = correct(text, row["expected"], row["other"])
        reads.append(read)
        print(f"Reproduced {len(reads)} of {len(report['records'])}", flush=True)

    for i, read in enumerate(reads, 1):

        def observe_review(event, **data):
            if event == "review":
                read["review"] = data["text"]
                read["limited"] = data["limited"]

        b.evidence(states[read["doc"]], read["question"], observe_review)
        print(f"Recorded review {i} of {len(reads)}", flush=True)
    return {
        "device": torch.cuda.get_device_name(device),
        "revisions": models,
        "captures": captures,
        "reads": reads,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", default="cuda:0")
    args = parser.parse_args()
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"
    torch.set_num_threads(3)
    data = record(args.device)
    (HERE / "replay.json").write_text(
        json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        + "\n",
        encoding="utf-8",
    )
