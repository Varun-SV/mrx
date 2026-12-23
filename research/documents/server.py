"""Loopback-only document service with separate write and question endpoints."""

from collections import OrderedDict
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from secrets import token_hex
from threading import Lock, Thread
from time import perf_counter

from research.routes.server import Handler as LabHandler, FILES as ROUTE_FILES
from .extract import extract, FORMATS, MAX_FILE

HERE = Path(__file__).resolve().parent
MEMORY_LIMIT = 2 * 1024**3
MAX_STATES = 8


class Lab:
    def __init__(self):
        self.lock = Lock()
        self.status = {"state": "loading"}
        self.sessions = OrderedDict()

    def start(self, device, download):
        try:
            import torch
            from .neural import load_pair

            torch.set_num_threads(3)
            self.source, self.reader = load_pair(device, download)
            self.status = {
                "state": "ready",
                "device": torch.cuda.get_device_name(device)
                if device.startswith("cuda")
                else "CPU",
                "source": self.source.model.config.name_or_path,
                "reader": self.reader.model.config.name_or_path,
                "layers": self.source.model.config.num_hidden_layers,
            }
            print("Document models ready", flush=True)
        except Exception as exc:
            print(f"Could not load the document models: {exc}", flush=True)
            self.status = {"state": "error", "detail": str(exc)[:400]}

    def transfer(self, kind, data, emit):
        from .neural import elapsed

        start = perf_counter()
        emit("extracting", kind=kind)
        text = extract(kind, data, emit)
        emit("extracted", characters=len(text), elapsed=elapsed(start))
        encode = perf_counter()
        memory = self.source.capture(text, emit)
        size = sum(s.size for s in memory)
        if size > MEMORY_LIMIT:
            raise ValueError(
                "State exceeds the local memory limit. Split the document and retry."
            )
        while (
            len(self.sessions) >= MAX_STATES
            or size + sum(s.size for state in self.sessions.values() for s in state)
            > MEMORY_LIMIT
        ):
            self.sessions.popitem(last=False)
        key = token_hex(16)
        self.sessions[key] = memory
        emit(
            "sealed", key=key, size=size, elapsed=elapsed(encode), total=elapsed(start)
        )

    def process(self, path, body, emit):
        if self.status["state"] != "ready":
            raise ValueError("Wait until both models have loaded.")
        from .neural import elapsed, check_question

        with self.lock:
            if path.startswith("/transfer/"):
                kind = path.removeprefix("/transfer/")
                if kind not in FORMATS or not isinstance(body, bytes):
                    raise ValueError("Transfer only the bytes of a supported document.")
                return self.transfer(kind, body, emit)
            if not isinstance(body, dict) or not isinstance(body.get("key"), str):
                raise ValueError("Supply a saved document key.")
            key = body["key"]
            if path == "/forget" and set(body) == {"key"}:
                self.sessions.pop(key, None)
                emit("forgotten")
                return
            if path not in ("/ask", "/evidence") or set(body) != {"key", "question"}:
                raise ValueError("Send only the state key and a question.")
            question = check_question(body["question"])
            if key not in self.sessions:
                raise ValueError("This state expired. Load the document again.")
            memory = self.sessions[key]
            self.sessions.move_to_end(key)
            emit("reading", sections=len(memory))
            if path == "/evidence":
                return self.reader.evidence(memory, question, emit)
            start = perf_counter()
            first = None

            def observe(event, **fields):
                nonlocal first
                if event == "answer" and first is None:
                    first = elapsed(start)
                    fields["first"] = first
                emit(event, **fields)

            reply, count = self.reader.answer(memory, question, observe)
            emit(
                "answered",
                text=reply,
                count=count,
                elapsed=elapsed(start),
                first=first,
                limited=count >= 256,
            )


class Handler(LabHandler):
    files = {
        **{
            name: ROUTE_FILES[name]
            for name in (
                "/lab.css",
                "/field.js",
                "/mark.svg",
                "/space.woff2",
                "/mono.woff2",
            )
        },
        "/": HERE / "web/index.html",
        "/documents.css": HERE / "web/documents.css",
        "/documents.js": HERE / "web/documents.js",
        "/evidence.js": HERE / "web/evidence.js",
        "/results.json": HERE / "results.json",
    }

    def do_POST(self):
        if not self.allowed():
            return self.send_error(403)
        upload = self.path.startswith("/transfer/") and self.path[10:] in FORMATS
        if not upload and self.path not in ("/ask", "/evidence", "/forget"):
            return self.send_error(404)
        expected = "application/octet-stream" if upload else "application/json"
        if self.headers.get_content_type() != expected:
            return self.send_error(415)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= (MAX_FILE if upload else 32768):
                return self.send_error(413)
            payload = self.rfile.read(length)
            if len(payload) != length:
                return self.send_error(400)
            body = payload if upload else json.loads(payload)
        except (ValueError, RecursionError):
            return self.send_error(400)

        self.headers_for("application/x-ndjson")

        def emit(event, **data):
            self.wfile.write(
                (json.dumps({"event": event, **data}, allow_nan=False) + "\n").encode()
            )
            self.wfile.flush()

        try:
            self.server.lab.process(self.path, body, emit)
        except (ConnectionError, TimeoutError):
            return
        except ValueError as exc:
            emit("error", detail=str(exc)[:300])
        except Exception as exc:
            print("Document request failed:", type(exc).__name__, flush=True)
            emit(
                "error",
                detail="Document inference failed. Try a shorter document or question.",
            )


def serve(args):
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as http:
        http.lab = Lab()
        Thread(
            target=http.lab.start, args=(args.device, args.download), daemon=True
        ).start()
        print(f"MRX Document lab at http://127.0.0.1:{http.server_port}/", flush=True)
        try:
            http.serve_forever()
        except KeyboardInterrupt:
            pass
