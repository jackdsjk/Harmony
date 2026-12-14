"""Harmony 的本机网页与同源作曲接口。只在回环地址监听，不保存录音。"""

import argparse
import base64
import json
import math
import os
import re
import struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore

if __package__:
    from . import composer
else:
    import composer

ROOT = Path(__file__).resolve().parents[1]
MODEL = "gemini-3.6-flash"
STATIC = {"index.html", "style.css", "app.js", "sounds.js", "microphone.js",
          "timbre.js", "score.js", "cloud.js"}
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}


def settings():
    values = {}
    path = ROOT / ".env"
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            name, _, value = line.partition("=")
            values[name.strip()] = value.strip().strip("\"'")
    key = os.getenv("GEMINI_API_KEY", values.get("GEMINI_API_KEY", "")).strip()
    model = os.getenv("GEMINI_MODEL", values.get("GEMINI_MODEL", MODEL))
    if not re.fullmatch(r"[a-zA-Z0-9._-]+", model):
        raise SystemExit("请检查 GEMINI_MODEL。")
    return key, model


def validate_take(take):
    if not isinstance(take, dict) or take.get("consent") is not True:
        raise composer.CompositionError("consent")
    if set(take) != {"audio", "style", "hits", "consent"} or take["style"] not in ("polish", "instrument"):
        raise ValueError
    # 只收前端重新编码的 PCM，不允许原文件的文件名、标签或额外数据块。
    if not isinstance(take["audio"], str):
        raise ValueError
    wav = base64.b64decode(take["audio"], validate=True)
    size = len(wav) - 44
    if not 320 <= size <= 96000 or size % 2:
        raise ValueError
    expected = struct.pack("<4sI8sIHHIIHH4sI", b"RIFF", 36 + size, b"WAVEfmt ", 16,
                           1, 1, 16000, 32000, 2, 16, b"data", size)
    if wav[:44] != expected:
        raise ValueError
    # 避免直接调用接口时将无声或严重削波的片段发往模型。
    samples = memoryview(wav)[44:]
    maximum = 0
    clipped = 0
    for (sample,) in struct.iter_unpack("<h", samples):
        maximum = max(maximum, abs(sample))
        clipped += abs(sample) >= 32440
    if maximum < 16 or clipped > math.ceil(size * .025 / 2):
        raise ValueError
    hits = take["hits"]
    if not isinstance(hits, list) or not 1 <= len(hits) <= 6:
        raise ValueError
    last = -1
    for hit in hits:
        if (not isinstance(hit, dict) or set(hit) != {"ms", "midi", "level"}
                or not all(type(value) is int for value in hit.values())
                or not last < hit["ms"] < size / 32 or not 1 <= hit["level"] <= 100
                or (hit["midi"] != 0 and not 28 <= hit["midi"] <= 108)):
            raise ValueError
        last = hit["ms"]
    return {k: take[k] for k in ("audio", "style", "hits")}


def parse_request(body):
    data = json.loads(body)
    if (not isinstance(data, dict) or set(data) != {"takes", "target"}
            or type(data["target"]) is not int or data["target"] not in (0, 1)
            or not isinstance(data["takes"], list) or len(data["takes"]) != 3):
        raise ValueError
    return [validate_take(take) for take in data["takes"]], data["target"]


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *args):
        pass

    def reply(self, status, data, mime="application/json"):
        if not isinstance(data, bytes):
            data = json.dumps(data, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def local_host(self):
        port = self.server.server_port
        return self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def do_GET(self):
        if not self.local_host():
            return self.reply(403, {"error": "forbidden"})
        name = self.path.split("?", 1)[0][1:] or "index.html"
        if name == "api/status":
            return self.reply(200, {"configured": bool(self.server.api_key)})
        if name not in STATIC:
            return self.reply(404, {"error": "not_found"})
        path = ROOT / "web" / name
        if not path.is_file() or path.is_symlink():
            return self.reply(404, {"error": "not_found"})
        self.reply(200, path.read_bytes(), TYPES[path.suffix])

    do_HEAD = do_GET

    def do_POST(self):
        if self.path != "/api/compose":
            return self.reply(404, {"error": "not_found"})
        if not self.local_host() or self.headers.get("Origin") != "http://" + self.headers["Host"]:
            return self.reply(403, {"error": "forbidden"})
        if not self.server.api_key:
            return self.reply(503, {"error": "unconfigured"})
        if self.headers.get_content_type() != "application/json" or "Transfer-Encoding" in self.headers:
            return self.reply(415, {"error": "input"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 400000:
                return self.reply(413, {"error": "input"})
            takes, target = parse_request(self.rfile.read(size))
        except (ValueError, RecursionError, TimeoutError):
            return self.reply(400, {"error": "input"})
        except composer.CompositionError:
            return self.reply(403, {"error": "consent"})

        if not self.server.slot.acquire(blocking=False):
            return self.reply(429, {"error": "busy"})
        try:
            score = self.server.compose(takes, target, api_key=self.server.api_key,
                                        model=self.server.model, timeout=40)
        except composer.CompositionError as exc:
            known = ("auth", "timeout", "rate_limit", "invalid_score", "unusable")
            return self.reply(502, {"error": exc.code if exc.code in known else "unavailable"})
        except Exception:
            return self.reply(502, {"error": "unavailable"})
        finally:
            self.server.slot.release()
        self.reply(200, {"score": score})


def create_server(port=4173, *, api_key="", model=MODEL, compose=composer.compose):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.api_key = api_key
    server.model = model
    server.compose = compose
    server.slot = BoundedSemaphore(1)
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default=4173, type=int)
    args = parser.parse_args()
    key, model_name = settings()
    with create_server(args.port, api_key=key, model=model_name) as server:
        mode = "已配置 Gemini，等待三人授权" if key else "未配置 GEMINI_API_KEY，仅本机试玩"
        print(f"Harmony · http://127.0.0.1:{server.server_port}/ · {mode}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
