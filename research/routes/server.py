"""Loopback-only dashboard. The two POST bodies are intentionally disjoint."""

from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
from secrets import token_hex
from threading import Lock, Thread
from time import perf_counter
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parents[1] / "docs" / "assets"
FILES = {
    "/": HERE / "web/index.html",
    "/lab.css": HERE / "web/lab.css",
    "/lab.js": HERE / "web/lab.js",
    "/field.js": HERE / "web/field.js",
    "/results.json": HERE / "results.json",
    "/mark.svg": ASSETS / "mrx-mark.svg",
    "/space.woff2": ASSETS / "fonts/SpaceGrotesk-Variable.woff2",
    "/mono.woff2": ASSETS / "fonts/JetBrainsMono-Variable.woff2",
}


class Lab:
    def __init__(self):
        self.status = {"state": "loading"}
        self.lock = Lock()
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
                "layer": self.source.layer,
            }
            print("Models ready", flush=True)
        except Exception as exc:
            print(f"Could not load the models: {exc}", flush=True)
            self.status = {"state": "error", "detail": str(exc)[:400]}

    def process(self, path, body, emit):
        if self.status["state"] != "ready":
            raise ValueError("The models are still loading or unavailable.")
        import torch
        from .neural import profile, unpack

        with self.lock, torch.inference_mode():
            if path == "/transfer":
                if set(body) != {"facts"} or not isinstance(body["facts"], list):
                    raise ValueError("A transfer accepts only facts.")
                emit("encoding")
                start = perf_counter()
                packet = self.source.capture(body["facts"])
                encoded = perf_counter()
                emit(
                    "encoded",
                    source=profile(unpack([packet], self.reader.width)),
                    size=len(packet.data),
                    elapsed=round((encoded - start) * 1000, 1),
                )
                start = perf_counter()
                memory = self.reader.open([packet])
                # This CPU read also synchronizes the asynchronous CUDA projection.
                projected = profile(memory[:, -1])
                elapsed = round((perf_counter() - start) * 1000, 1)
                key = token_hex(12)
                # Discard the map text and A's state. Only B's input tensor survives.
                self.sessions[key] = memory
                if len(self.sessions) > 32:
                    self.sessions.popitem(last=False)
                emit("sealed", key=key, projected=projected, elapsed=elapsed)
                return
            guided = set(body) == {"key", "start", "hops"}
            generated = (
                set(body) == {"key", "start", "hops", "mode"}
                and body["mode"] == "generate"
            )
            if path != "/ask" or not (
                guided or generated or set(body) == {"key", "question"}
            ):
                raise ValueError("Send a saved key and a question only.")
            key = body["key"]
            if not isinstance(key, str) or key not in self.sessions:
                raise ValueError("This map expired. Transfer the map again.")
            memory = self.sessions[key]
            emit("reading", key=key)
            start = perf_counter()
            if not guided:
                tokens = (
                    self.reader.generate_path(memory, [body["start"]], body["hops"])
                    if generated
                    else self.reader.ask(memory, [body["question"]])
                )
                for text in tokens:
                    emit("token", text=text[0])
            else:
                for names, signal in self.reader.follow(
                    memory, [body["start"]], body["hops"], telemetry=True
                ):
                    emit(
                        "hop",
                        station=names[0],
                        signal=signal,
                        elapsed=round((perf_counter() - start) * 1000, 1),
                    )
                    if not names[0]:
                        break
            emit("answered", elapsed=round((perf_counter() - start) * 1000, 1))


class Handler(BaseHTTPRequestHandler):
    files = FILES

    def allowed(self):
        host = self.headers.get("Host")
        origin = self.headers.get("Origin")
        return host in (
            f"127.0.0.1:{self.server.server_port}",
            f"localhost:{self.server.server_port}",
        ) and (not origin or origin == "http://" + host)

    def headers_for(self, content_type, size=None):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        )
        if size is not None:
            self.send_header("Content-Length", str(size))
        self.end_headers()

    def do_GET(self):
        if not self.allowed():
            return self.send_error(403)
        route = urlsplit(self.path).path
        if route == "/status":
            payload = json.dumps(self.server.lab.status).encode()
            mime = "application/json"
        else:
            path = self.files.get(route)
            if path is None or not path.is_file():
                return self.send_error(404)
            payload = path.read_bytes()
            mime = {".js": "text/javascript", ".woff2": "font/woff2"}.get(
                path.suffix
            ) or mimetypes.guess_type(path.name)[0]
        self.headers_for(mime, len(payload))
        self.wfile.write(payload)

    def do_POST(self):
        if not self.allowed() or self.headers.get_content_type() != "application/json":
            return self.send_error(403)
        if self.path not in ("/transfer", "/ask"):
            return self.send_error(404)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 1 <= size <= 8192:
                return self.send_error(413)
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                return self.send_error(400)
        except ValueError:
            return self.send_error(400)
        self.headers_for("application/x-ndjson")

        def emit(event, **data):
            self.wfile.write((json.dumps({"event": event, **data}) + "\n").encode())
            self.wfile.flush()

        try:
            self.server.lab.process(self.path, body, emit)
        except (ConnectionError, TimeoutError):
            return
        except ValueError as exc:
            emit("error", detail=str(exc))
        except Exception as exc:
            print(f"Inference failed: {exc}", flush=True)
            emit("error", detail="Model inference failed. Check the local server log.")


def serve(args):
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.lab = Lab()
        Thread(
            target=server.lab.start, args=(args.device, args.download), daemon=True
        ).start()
        print(f"MRX live lab at http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
