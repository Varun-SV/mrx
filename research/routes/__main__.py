import argparse
import os


def main():
    parser = argparse.ArgumentParser(prog="python -m research.routes")
    parser.add_argument("--device", default="cuda:0")
    parser.add_argument(
        "--download", action="store_true", help="Allow fetching model weights"
    )
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument(
        "--benchmark", action="store_true", help="Run the frozen-map evaluation"
    )
    parser.add_argument("--out", default="routes-results.json", help="Benchmark output")
    args = parser.parse_args()
    if not args.download:
        os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    if args.benchmark:
        from .benchmark import run

        run(args)
    else:
        from .server import serve

        serve(args)


if __name__ == "__main__":
    main()
