"""Local, opt-in MRX research CLI. Run with python -m research.latent --help."""

import argparse
import os
from pathlib import Path
import sys

from .prompts import FORMATS, steps

DEFAULT_A = "unsloth/llama-3.2-1b-instruct-unsloth-bnb-4bit"
DEFAULT_B = "gpt2"


def arguments():
    parser = argparse.ArgumentParser(
        prog="python -m research.latent",
        description="MRX neural handoff experiment. Answers and intermediate values must be digits 0-9.",
    )
    parser.add_argument(
        "--reasoner", default=DEFAULT_A, help="Local Transformers model A"
    )
    parser.add_argument(
        "--executor", default=DEFAULT_B, help="Local Transformers model B"
    )
    parser.add_argument(
        "--device", default="cuda:0", help="Both models use this device"
    )
    parser.add_argument(
        "--layer", type=int, default=-2, help="A hidden layer, default penultimate"
    )
    parser.add_argument(
        "--download",
        action="store_true",
        help="Allow model downloads from Hugging Face",
    )
    parser.add_argument("--format", choices=FORMATS, default="json")
    parser.add_argument(
        "--tune-writer",
        action="store_true",
        help="Fit ten input vectors to the executor's JSON and XML behavior",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    ask = commands.add_parser("ask", help="One digit question or expression")
    ask.add_argument("request")
    commands.add_parser("live", help="Keep models warm and continue with +N or -N")
    bench = commands.add_parser("benchmark", help="Run held-out examples and controls")
    bench.add_argument("--out", type=Path, help="Write summary JSON")
    bench.add_argument(
        "--trials", type=Path, help="Write per-example predictions as JSONL"
    )
    args = parser.parse_args()
    if args.command == "ask":
        steps(args.request)
    return args


def render(experiment, state, style):
    experiment.writer.generate(
        state.message, style, lambda s: print(s, end="", flush=True)
    )
    print(flush=True)


def live(experiment, style):
    print(
        "Use 3+4, then -2. Keep every value in 0-9. Switch with :xml or :json. "
        "Use :reset or :quit.",
        file=sys.stderr,
    )
    previous = None
    while True:
        try:
            line = input("mrx> " if sys.stdin.isatty() else "").strip()
        except EOFError:
            return
        if line == ":quit":
            return
        if line == ":reset":
            previous = None
            continue
        if line in (":json", ":xml"):
            style = line[1:]
            if previous is not None:
                render(experiment, previous, style)
            continue
        try:
            previous = experiment.run(line, previous)
        except ValueError as exc:
            print(exc, file=sys.stderr)
            continue
        render(experiment, previous, style)


def main():
    args = arguments()
    if not args.download:
        # Transformers may check for adapter metadata even with local_files_only.
        os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    import torch
    from .bridge import Decoder, Experiment, tune_writer

    if args.device.startswith("cuda") and not torch.cuda.is_available():
        raise ValueError(
            "CUDA is unavailable. Use --device cpu with CPU-compatible models."
        )
    print(
        "Research only. A single digit is required at every step.",
        file=sys.stderr,
        flush=True,
    )
    a = Decoder.load(args.reasoner, args.device, args.download)
    b = Decoder.load(args.executor, args.device, args.download)
    anchors = tune_writer(b) if args.tune_writer else None
    control = (
        a.model.config.num_hidden_layers // 2 if args.command == "benchmark" else None
    )
    with torch.inference_mode():
        experiment = Experiment(a, b, args.layer, control, anchors)
        if args.command == "ask":
            render(experiment, experiment.run(args.request), args.format)
        elif args.command == "live":
            live(experiment, args.format)
        else:
            from .benchmark import benchmark

            benchmark(experiment, control, args.out, args.trials)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ImportError, ValueError, RuntimeError) as exc:
        sys.exit(f"MRX latent experiment: {exc}")
    except KeyboardInterrupt:
        sys.exit(130)
