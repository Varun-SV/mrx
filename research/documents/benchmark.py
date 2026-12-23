"""Paired, fictional document QA. Record complete model replies for inspection."""

from collections import Counter
import json
from pathlib import Path
import re
from statistics import median
from time import perf_counter

import torch

from .neural import Source, elapsed, load_pair


# Two versions of each case. None of the questions is included in a document.
DOCUMENTS = [
    (
        "The Runnel arts festival is based in Falbridge. The repair workshop moves to "
        "the west hall when it rains. The west hall is supervised by Nina Vale. The east "
        "hall is supervised by Eric Moss. Children must bring a blue pass. There are "
        "35 workbenches in total. Eight are reserved for staff.",
        "The Runnel arts festival is based in Norhaven. The repair workshop moves to "
        "the east hall when it rains. The west hall is supervised by Nina Vale. The east "
        "hall is supervised by Eric Moss. Children must bring a yellow pass. There are "
        "42 workbenches in total. Nine are reserved for staff.",
    ),
    (
        "Channel 19 is reserved for the Northstar expedition. During bad weather the boat "
        "must use its backup port. Caligo is its primary port and Tern Bay its backup port. "
        "The expedition starts on Thursday. Its 64 water bottles include 14 for emergency use.",
        "Channel 37 is reserved for the Northstar expedition. During bad weather the boat "
        "must use its backup port. Tern Bay is its primary port and Caligo its backup port. "
        "The expedition starts on Sunday. Its 72 water bottles include 13 for emergency use.",
    ),
    (
        "Juniper studio ships orders from Darsen. Overnight deliveries go through "
        "the copper desk. The copper desk uses courier Solvia. The silver desk uses "
        "courier Brio. The warehouse closes at 6 PM. A carton contains 6 trays with "
        "4 lenses per tray.",
        "Juniper studio ships orders from Kelmere. Overnight deliveries go through "
        "the silver desk. The copper desk uses courier Solvia. The silver desk uses "
        "courier Brio. The warehouse closes at 8 PM. A carton contains 7 trays with "
        "5 lenses per tray.",
    ),
    (
        "The field trip has been moved to April because of flooding. The science group "
        "will ride the red coach. The red coach leaves from Oak Square and the white coach "
        "leaves from Pine Street. There are 28 students and 5 teachers on the trip.",
        "The field trip has been moved to August because of construction. The science group "
        "will ride the white coach. The red coach leaves from Oak Square and the white coach "
        "leaves from Pine Street. There are 32 students and 6 teachers on the trip.",
    ),
]


def questions():
    return [
        [
            ("fact", "Which town is putting on the event?", "Falbridge", "Norhaven"),
            ("fact", "What color pass should my child take?", "blue", "yellow"),
            (
                "link",
                "It's pouring. Who supervises the hall where the repair workshop will be held? Give their full name.",
                "Nina Vale",
                "Eric Moss",
            ),
            (
                "math",
                "How many workbenches are left for people who aren't staff? Write the number in digits.",
                "27",
                "33",
            ),
            ("missing", "What is the festival's admission fee?", None, None),
        ],
        [
            (
                "fact",
                "Which radio channel do we use for this trip? Give the number.",
                "19",
                "37",
            ),
            ("fact", "On what day do we set out?", "Thursday", "Sunday"),
            (
                "link",
                "We're caught in a storm. Where should our boat dock? Just name the port.",
                "Tern Bay",
                "Caligo",
            ),
            (
                "math",
                "How many bottles can we use without dipping into emergency supplies? Write the number in digits.",
                "50",
                "59",
            ),
            ("missing", "What's the captain's surname?", None, None),
        ],
        [
            ("fact", "Where do the orders leave from?", "Darsen", "Kelmere"),
            ("fact", "When does the warehouse shut for the day?", "6 PM", "8 PM"),
            (
                "link",
                "I need my order by tomorrow morning. Which courier handles overnight shipping? Name just the courier.",
                "Solvia",
                "Brio",
            ),
            (
                "math",
                "If I buy a whole carton, how many lenses do I get? Write the number in digits.",
                "24",
                "35",
            ),
            ("missing", "What is the price of a single lens?", None, None),
        ],
        [
            (
                "fact",
                "Which month will the outing take place in now?",
                "April",
                "August",
            ),
            ("fact", "What caused the plan to change?", "flooding", "construction"),
            (
                "link",
                "I'm joining the science group. Where do I go to board my coach? Just name the location.",
                "Oak Square",
                "Pine Street",
            ),
            (
                "math",
                "How many people are going altogether, counting students and teachers? Write the number in digits.",
                "33",
                "38",
            ),
            ("missing", "How many nights are they staying?", None, None),
        ],
    ]


def correct(answer, expected, other):
    # Strict abstention phrase. A reply giving both versions earns no credit.
    compact = " ".join(answer.casefold().split())
    if expected is None:
        return compact.rstrip(".") == "not stated in the document"

    def has(value):
        return bool(
            re.search(r"(?<!\w)" + re.escape(value.casefold()) + r"(?!\w)", compact)
        )

    return has(expected) and not has(other)


def summarize(rows):
    scores = {}
    for name in ("transfer", "own", "swapped", "empty"):
        totals = Counter()
        for r in rows:
            if correct(r[name], r["expected"], r["other"]):
                totals[r["kind"]] += 1
        scores[name] = {k: totals[k] for k in ("fact", "link", "math", "missing")}
    return scores


def run(args):
    a, b = load_pair(args.device, args.download)
    control = Source(b.model.base_model, b.tokenizer)
    # All documents frozen before any new question is read.
    docs = [s for pair in DOCUMENTS for s in pair]
    a.capture("Warm up.")
    memories = []
    timings = []
    for text in docs:
        t = perf_counter()
        memories.append(a.capture(text))
        timings.append(elapsed(t))
    own = [control.capture(text) for text in docs]
    empty = control.capture("[No document provided.]")
    rows = []
    for i, group in enumerate(questions()):
        for kind, q, x, y in group:
            for variant in (0, 1):
                k = 2 * i + variant
                row = dict(
                    doc=k,
                    kind=kind,
                    question=q,
                    expected=(x, y)[variant],
                    other=(y, x)[variant],
                )
                for method, state in (
                    ("transfer", memories[k]),
                    ("own", own[k]),
                    ("empty", empty),
                ):
                    t = perf_counter()

                    def observe(event, **details):
                        if method == "transfer" and event == "answer":
                            row.setdefault("first_ms", elapsed(t))

                    row[method], n = b.answer(state, q, observe, limit=64)
                    if method == "transfer":
                        row.update(total_ms=elapsed(t), tokens=n)
                rows.append(row)
            # Paired questions are identical. The other answer is exactly the
            # prediction under the swapped cache with greedy decoding.
            rows[-2]["swapped"] = rows[-1]["transfer"]
            rows[-1]["swapped"] = rows[-2]["transfer"]
            print(len(rows), "of 40", flush=True)
    report = {
        "models": [
            {"name": d.config.name_or_path, "revision": d.config._commit_hash}
            for d in (a.model, b.model)
        ],
        "device": torch.cuda.get_device_name(args.device)
        if args.device.startswith("cuda")
        else "CPU",
        "torch": torch.__version__,
        "documents": docs,
        "capture_ms": timings,
        "packet_bytes": [sum(s.size for s in mem) for mem in memories],
        "median_first_ms": median(r["first_ms"] for r in rows if "first_ms" in r),
        "median_answer_ms": median(r["total_ms"] for r in rows),
        "scores": summarize(rows),
        "records": rows,
    }
    Path(args.out).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(report["scores"], flush=True)
