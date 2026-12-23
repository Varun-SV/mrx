"""The evaluator has the reference route map. The answering function never does."""

from itertools import permutations
import json
from pathlib import Path
import random
from statistics import median
from time import perf_counter

import torch

from .neural import FORMS, STATIONS, load_pair

SEED = 84913
NEW_FORMS = (
    "Deliveries go to {1} when dispatched from {0}.",
    "A parcel leaving {0} is delivered next to {1}.",
)


def make_maps():
    rng = random.Random(SEED)
    loops = rng.sample(list(permutations(STATIONS[1:])), 48)
    for loop in loops:
        nodes = ("A", *loop)
        edges = list(zip(nodes, nodes[1:] + nodes[:1]))
        rng.shuffle(edges)
        yield dict(edges)


def describe(graph, index, forms=FORMS):
    return [
        forms[(index + i) % len(forms)].format(x, y)
        for i, (x, y) in enumerate(graph.items())
    ]


def reference(graph, start):
    stops = []
    for _ in range(3):
        start = graph[start]
        stops.append(start)
    return "".join(stops)


def paths(b, memory, starts):
    hops = [names for names, _ in b.follow(memory, starts, 3)]
    return ["".join(tok or "?" for tok in path) for path in zip(*hops)]


def parse_completion(text):
    """Score only B's generated text, retaining malformed or missing stops as errors."""
    parts = text.strip().split(" -> ")
    return "".join(
        parts[i] if i < len(parts) and parts[i] in list(STATIONS) else "?"
        for i in range(3)
    )


def completions(b, memory, starts):
    tokens = list(b.generate_path(memory, starts, 3))
    return ["".join(row) for row in zip(*tokens)]


def score(records, method):
    pairs = [(r["target"], r[method]) for r in records]
    return {
        "endpoints": [sum(t[i] == p[i] for t, p in pairs) for i in range(3)],
        "full_paths": sum(t == p for t, p in pairs),
        "both_starts": sum(
            all(t == p for t, p in pairs[i : i + 2]) for i in range(0, len(pairs), 2)
        ),
    }


@torch.inference_mode()
def evaluate(a, b):
    graphs = list(make_maps())
    packets = [a.capture(describe(g, i)) for i, g in enumerate(graphs)]
    unusual = [a.capture(describe(g, i, NEW_FORMS)) for i, g in enumerate(graphs)]
    # Seal the complete dataset before even drawing a starting station.
    rng = random.Random(SEED + 1)
    questions = [rng.sample(STATIONS, 2) for _ in packets]
    assert len({p.data for p in packets}) == len(graphs)
    results = []
    for offset in range(0, len(graphs), 8):
        portion = slice(offset, offset + 8)
        examples = graphs[portion]
        starts = sum(questions[portion], [])
        memory = b.open(packets[portion])
        # Positive control. Give B a compact, perfectly transcribed text table.
        text = [
            "Routes:" + "".join(f"\nFrom {x} -> {y}" for x, y in graph.items())
            for graph in examples
        ]
        canonical = b.b.embed(b.b.tokens(text).input_ids)
        expanded = memory.repeat_interleave(2, 0)
        swapped = memory.roll(1, 0).repeat_interleave(2, 0)
        text_inputs = canonical.repeat_interleave(2, 0)
        guesses = {
            "neural": paths(b, expanded, starts),
            "swapped": paths(b, swapped, starts),
            "constant": paths(
                b, memory.mean(0, keepdim=True).expand_as(expanded), starts
            ),
            "text": paths(b, text_inputs, starts),
            "new_wording": paths(
                b, b.open(unusual[portion]).repeat_interleave(2, 0), starts
            ),
        }
        raw = {
            name: completions(b, inputs, starts)
            for name, inputs in (
                ("generate", expanded),
                ("generate_swapped", swapped),
                ("generate_text", text_inputs),
            )
        }
        for name, lines in raw.items():
            guesses[name] = [parse_completion(line) for line in lines]
        # No repeated inference or station selection by the host in this condition.
        direct = []
        for length in ("one stop", "two stops", "three stops"):
            prompts = [
                f"Leaving {s}, where will I arrive after {length}?" for s in starts
            ]
            tokens = next(b.ask(expanded, prompts, limit=1))
            direct.append(
                [v.strip() if v.strip() in list(STATIONS) else "?" for v in tokens]
            )
        guesses["direct"] = ["".join(p) for p in zip(*direct)]
        for i, start in enumerate(starts):
            graph = examples[i // 2]
            results.append(
                {
                    "map": offset + i // 2,
                    "start": start,
                    "target": reference(graph, start),
                    "donor": reference(examples[i // 2 - 1], start),
                    **{k: v[i] for k, v in guesses.items()},
                    "completions": {k: v[i] for k, v in raw.items()},
                }
            )
        print(f"Evaluated {offset + 8} maps", flush=True)
    return {
        "seed": SEED,
        "maps": len(graphs),
        "graphs": graphs,
        "queries": len(results),
        "packet_bytes": len(packets[0].data),
        "scores": {name: score(results, name) for name in guesses},
        "donor_matches": sum(r["swapped"] == r["donor"] for r in results),
        "generate_donor_matches": sum(
            r["generate_swapped"] == r["donor"] for r in results
        ),
        "records": results,
    }


@torch.inference_mode()
def timing(a, b):
    elapsed = []
    for i, graph in enumerate(list(make_maps())[:21]):
        t0 = perf_counter()
        packet = a.capture(describe(graph, i))
        memory = b.open([packet])
        if memory.is_cuda:
            torch.cuda.synchronize(memory.device)
        t1 = perf_counter()
        start = [STATIONS[i % 6]]
        list(b.follow(memory, start, 3))
        t2 = perf_counter()
        list(b.generate_path(memory, start, 3))
        if i:
            elapsed.append(
                ((t1 - t0) * 1000, (t2 - t1) * 1000, (perf_counter() - t2) * 1000)
            )
    return {
        name: {"median_ms": round(median(v), 1), "p95_ms": round(sorted(v)[18], 1)}
        for name, v in zip(("transfer", "three_hops", "generate"), zip(*elapsed))
    }


def run(args):
    a, b = load_pair(args.device, args.download)
    report = evaluate(a, b)
    report["warm_20"] = timing(a, b)
    report["models"] = [
        {"model": d.model.config.name_or_path, "revision": d.model.config._commit_hash}
        for d in (a.decoder, b.b)
    ]
    report["device"] = (
        torch.cuda.get_device_name(b.b.device) if b.b.device.type == "cuda" else "CPU"
    )
    report["torch"] = torch.__version__
    Path(args.out).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(report["scores"], report["warm_20"], flush=True)
