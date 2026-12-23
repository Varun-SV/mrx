"""Reproducible interventions and text controls. Only this module uses A's output head."""

import json
import math
import random
import sys
from importlib.metadata import version
from statistics import median
from time import perf_counter

import torch

from .prompts import EXAMPLES, FORMATS, PREFIX, calibration, steps

SEED = 7301
QUESTIONS = [
    ("How many corners does a circle have?", 0),
    ("How many goals does a team score if it never scores?", 0),
    ("How many moons does Earth have?", 1),
    ("How many wheels are on a unicycle?", 1),
    ("How many wings does a sparrow have?", 2),
    ("How many halves make a whole?", 2),
    ("How many wheels does a tricycle have?", 3),
    ("How many letters are in the word sun?", 3),
    ("How many seasons are in a year in a temperate climate?", 4),
    ("How many quarters make one US dollar?", 4),
    ("How many sides does a pentagon have?", 5),
    ("How many vowels are in the list a, e, i, o, u?", 5),
    ("How many faces does a cube have?", 6),
    ("How many legs does an ant have?", 6),
    ("How many colors are traditionally counted in a rainbow?", 7),
    ("How many continents are in the seven-continent model?", 7),
    ("How many sides does an octagon have?", 8),
    ("How many bits make one byte?", 8),
    ("How many lives is a cat said to have in the English proverb?", 9),
    ("What is the largest single decimal digit?", 9),
]


def cases(extended=False):
    # Hold out right operands 3..9 and exclude demonstrations at every step.
    # Never revisit a value, so a chain cannot cancel down to a previous answer.
    rng = random.Random(SEED)
    rows = [(str(i), [i]) for i in range(10)]
    for length in range(1, 5 if extended else 4):
        rows = [
            (expr + f"{new - history[-1]:+}", history + [new])
            for expr, history in rows
            for new in range(10)
            if new not in history
            and abs(new - history[-1]) >= 3
            and f"{history[-1]}{new - history[-1]:+}" not in EXAMPLES
        ]
        if length >= 2:
            selected = []
            for d in range(10):
                pool = [expr for expr, history in rows if history[-1] == d]
                selected.extend((expr, d) for expr in rng.sample(pool, 10))
            rng.shuffle(selected)
            yield f"{length}_operations", selected
        if length == 3:
            yield "questions", rng.sample(QUESTIONS, len(QUESTIONS))


def greedy(decoder, hidden):
    ids = decoder.model.get_output_embeddings()(hidden).argmax(-1)
    return [t.strip() for t in decoder.tokenizer.batch_decode(ids[:, None])]


def text_path(exp, parts):
    """Decode the unrestricted top token at each step. A non-digit is a failed handoff."""
    carry = None
    valid = [True] * len(parts[0])
    for prompts in parts:
        hidden = exp.a.read(prompts, (-1,), carry)[-1]
        tokens = greedy(exp.a, hidden)
        ok = [len(t) == 1 and t in "0123456789" for t in tokens]
        valid = [a and b for a, b in zip(valid, ok)]
        # Dummy rows keep the batch rectangular. They are always scored as failures.
        ids = [int(t) if good else 0 for t, good in zip(tokens, ok)]
        carry = exp.digits.carry[ids]
    return exp.digits.message[ids], [
        t if keep else "" for t, keep in zip(tokens, valid)
    ]


def prepare(requests):
    split = [steps(q) for q in requests]
    if len({len(row) for row in split}) != 1:
        raise ValueError("Group requests with equal step counts.")
    if len(split[0]) == 1 and split[0][0].startswith("Q:"):
        return [[row[0] for row in split]]
    return [
        [(PREFIX if i == 0 else "") + part + "=" for part in col]
        for i, col in enumerate(zip(*split))
    ]


def path(exp, parts, layer, swap=False, projection=None):
    project = projection or exp.maps[layer]
    carry = None
    for i, prompts in enumerate(parts):
        state = project(exp.a.read(prompts, (layer,), carry)[layer])
        carry = state.carry.roll(1, 0) if swap and i == 0 else state.carry
    return state.message


def trial(exp, requests, control):
    """Requests only. No ground truth is available while computing predictions."""
    parts = prepare(requests)
    whole = [PREFIX + q + "=" for q in requests] if len(parts) > 1 else parts[0]
    final = exp.a.read(whole, (-1, exp.layer))
    text, decoded = text_path(exp, parts)
    raw = {
        "A_whole": greedy(exp.a, final[-1]),
        "B_whole": greedy(exp.writer.b, exp.writer.b.read(whole, (-1,))[-1]),
        "A_steps": decoded,
    }
    latent = path(exp, parts, exp.layer)
    messages = {
        "latent": latent,
        "swapped": latent.roll(1, 0),
        "constant": exp.maps[exp.layer].bias[-latent.size(1) :].expand_as(latent),
        "middle_layer": path(exp, parts, control),
        "text": text,
    }
    if len(parts) > 1:
        messages["whole"] = exp.maps[exp.layer](final[exp.layer]).message
        messages["swapped_carry"] = path(exp, parts, exp.layer, swap=True)
    if exp.untuned is not None:
        messages["untuned"] = path(exp, parts, exp.layer, projection=exp.untuned)
        messages["untuned_text"] = exp.writer.b.digits(True)[
            [int(t or 0) for t in decoded]
        ]
    outputs = {}
    for method, message in messages.items():
        outputs[method] = {}
        for style in FORMATS:
            lines = exp.writer.generate(message, style)
            if method in ("text", "untuned_text"):
                lines = [line if d else "" for line, d in zip(lines, decoded)]
            outputs[method][style] = lines
    return raw, outputs


def parse(line, style):
    # Exact line match. Invalid generations count against both accuracy and format.
    return next((d for d in range(10) if line == FORMATS[style].format(d)), None)


def summarize(records):
    result = {"n": len(records), "raw_correct": {}, "methods": {}}
    result["same_gold_after_swap"] = sum(r["gold"] == r["donor_gold"] for r in records)
    for name in records[0]["raw"]:
        result["raw_correct"][name] = sum(
            r["raw"][name] == str(r["gold"]) for r in records
        )
    for method in records[0]["outputs"]:
        counts = dict(
            json_correct=0, xml_correct=0, both_correct=0, both_valid=0, disagreements=0
        )
        for item in records:
            x, y = (parse(item["outputs"][method][s], s) for s in ("json", "xml"))
            counts["json_correct"] += x == item["gold"]
            counts["xml_correct"] += y == item["gold"]
            counts["both_correct"] += x == y == item["gold"]
            counts["both_valid"] += x is not None and y is not None
            counts["disagreements"] += x is not None and y is not None and x != y
        result["methods"][method] = counts
    return result


def timings(exp, requests):
    # Alternating order, batch size one, warm models. Token conversion syncs the GPU.
    times = {"latent": [], "text": []}
    first = []
    for i, request in enumerate([requests[0]] + requests):
        for method in ["text", "latent"] if i % 2 else ["latent", "text"]:
            start = perf_counter()
            if method == "latent":
                message = exp.run(request).message
            else:
                message, _ = text_path(exp, prepare([request]))
            marks = []
            exp.writer.generate(message, "json", lambda _: marks.append(perf_counter()))
            if i:
                times[method].append((perf_counter() - start) * 1000)
                if method == "latent":
                    first.append((marks[0] - start) * 1000)
    times["latent_first_token"] = first
    return {
        k: {
            "n": len(v),
            "median_ms": round(median(v), 1),
            "p95_ms": round(sorted(v)[math.ceil(0.95 * len(v)) - 1], 1),
        }
        for k, v in times.items()
    }


def benchmark(exp, control, out, trials):
    def describe(decoder):
        cfg = decoder.model.config
        return {
            "model": cfg.name_or_path,
            "revision": getattr(cfg, "_commit_hash", None),
            "width": decoder.embed.weight.size(1),
            "dtype": str(decoder.dtype),
        }

    report = {
        "reasoner": describe(exp.a),
        "executor": describe(exp.writer.b),
        "device": torch.cuda.get_device_name(exp.a.device)
        if exp.a.device.type == "cuda"
        else "CPU",
        "versions": {
            name: version(name) for name in ("torch", "transformers", "accelerate")
        },
        "layer": exp.layer,
        "control_layer": control,
        "seed": SEED,
        "calibration_prompts": len(calibration()),
        "tuned_writer": exp.untuned is not None,
        "scores": {},
    }
    records = []
    for task, examples in cases(extended=exp.untuned is not None):
        group = []
        for i in range(0, len(examples), 20):
            batch = examples[i : i + 20]
            raw, responses = trial(exp, [q for q, _ in batch], control)
            for j, (q, gold) in enumerate(batch):
                group.append(
                    {
                        "task": task,
                        "input": q,
                        "gold": gold,
                        "donor_gold": batch[j - 1][1],
                        "raw": {k: v[j] for k, v in raw.items()},
                        "outputs": {
                            m: {s: v[j] for s, v in outputs.items()}
                            for m, outputs in responses.items()
                        },
                    }
                )
        records.extend(group)
        report["scores"][task] = summarize(group)
        print(
            task,
            report["scores"][task]["methods"]["latent"],
            file=sys.stderr,
            flush=True,
        )
    if trials:
        trials.write_text(
            "".join(json.dumps(r) + "\n" for r in records), encoding="utf-8"
        )
    report["warm_two_op_json"] = timings(exp, [r["input"] for r in records[:30]])
    payload = json.dumps(report, indent=2) + "\n"
    if out:
        out.write_text(payload, encoding="utf-8")
    print(payload, end="")
