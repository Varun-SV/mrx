import argparse
import os


def main():
    parser = argparse.ArgumentParser(description="MRX document handoff lab")
    parser.add_argument("--port", type=int, default=8789)
    parser.add_argument("--device", default="cuda:0")
    parser.add_argument(
        "--download",
        action="store_true",
        help="Allow downloading the two Qwen checkpoints",
    )
    parser.add_argument("--benchmark", action="store_true")
    parser.add_argument("--out", default="document-results.json")
    args = parser.parse_args()
    if not args.download:
        os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    if args.benchmark:
        import torch
        from .benchmark import run

        torch.set_num_threads(3)
        run(args)
    else:
        from .server import serve

        serve(args)


if __name__ == "__main__":
    main()
