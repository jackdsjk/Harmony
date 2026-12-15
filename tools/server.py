"""Harmony 的本机网页与同源作曲、乐器接口。只在回环地址监听，不保存录音。"""

import argparse
import base64
import json
import math
import os
import re
import secrets
import struct
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore
from urllib.parse import urlsplit

if __package__:
    from . import composer, instruments
else:
    import composer, instruments

ROOT = Path(__file__).resolve().parents[1]
MODEL = "gemini-3.6-flash"
ASTRA_MODEL = "gpt-6.3-astra"
STATIC = {"index.html", "style.css", "app.js", "sounds.js", "microphone.js",
          "pitchy.js", "denoise.js", "timbre.js", "retune.js", "backing.js", "score.js", "cloud.js",
          "profile.js", "match.js", "kit.js", "recognize.js"}
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}


def settings():
    values = {}
    path = ROOT / ".env"
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            name, _, value = line.partition("=")
            values[name.strip()] = value.strip().strip("\"'")

    def read(name):
        return os.getenv(name, values.get(name, "")).strip()

    # 保留旧版只配置 Gemini 的用法。中转的地址与密钥必须来自同一处，避免误发给另一个服务。
    provider = read("HARMONY_PROVIDER") or ("astra" if read("ASTRA_API_KEY") or read("ASTRA_BASE_URL") else "gemini")
    if provider == "astra":
        key, url = read("ASTRA_API_KEY"), read("ASTRA_BASE_URL")
        if key and ("ASTRA_API_KEY" in os.environ) != ("ASTRA_BASE_URL" in os.environ):
            raise SystemExit("请在同一份 .env 或同一个终端中设置 ASTRA_API_KEY 和 ASTRA_BASE_URL。")
        return dict(provider=provider, api_key=key, model=read("ASTRA_MODEL") or ASTRA_MODEL, base_url=url)
    if provider == "gemini":
        return dict(provider=provider, api_key=read("GEMINI_API_KEY"), model=read("GEMINI_MODEL") or MODEL)
    raise SystemExit("HARMONY_PROVIDER 只支持 astra 或 gemini。")


def astra_endpoint(value):
    """明确指定收件方。只允许 HTTPS 域名、可选端口和路径，不接受用户名、查询串或片段。"""
    try:
        if not value.isascii() or re.search(r"[\x00-\x20\x7f?#\\]", value):
            raise ValueError
        url = urlsplit(value)
        if (url.scheme != "https" or not url.hostname or url.port == 0
                or not re.fullmatch(r"[a-zA-Z0-9.-]+(?::[0-9]+)?", url.netloc)
                or len(url.hostname) > 253
                or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                           for label in url.hostname.split("."))):
            raise ValueError
        path = url.path.rstrip("/") or "/v1"
        if not re.fullmatch(r"(?:/[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*)*/v1", path):
            raise ValueError
    except ValueError:
        raise SystemExit("请将 ASTRA_BASE_URL 设为中转的 HTTPS 地址，形如 https://域名/v1，不要附带密钥。") from None
    return "https://" + url.netloc.lower() + path


def validate_take(take):
    if not isinstance(take, dict) or take.get("consent") is not True:
        raise composer.CompositionError("consent")
    if set(take) != {"audio", "style", "hits", "consent"} or take["style"] not in ("polish", "instrument", "band"):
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
    band = take["style"] == "band"
    fields = {"ms", "midi", "level", "voice"} if band else {"ms", "midi", "level"}
    last = -1
    for hit in hits:
        if (not isinstance(hit, dict) or set(hit) != fields
                or (band and hit["voice"] not in composer.BAND_VOICES)
                or not all(type(hit[key]) is int for key in ("ms", "midi", "level"))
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
        if name == "api/instruments":
            # 同源 GET 可能不带 Origin。自定义头阻止跨站页面借图片等请求触发首次加载。
            if (self.command != "GET" or self.headers.get("X-Harmony-Kit") != "1"
                    or self.headers.get("Origin") not in (None, "http://" + self.headers["Host"])
                    or self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin"):
                return self.reply(403, {"error": "forbidden"})
            try:
                bank = instruments.load_bank()
            except Exception:
                return self.reply(503, {"error": "instruments_unavailable"})
            return self.reply(200, bank)
        if name == "api/status":
            if not self.server.api_key:
                return self.reply(200, {"configured": False})
            return self.reply(200, {"configured": True, "provider": self.server.provider,
                                    "host": self.server.destination, "route": self.server.route})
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
            # 先读完限长的请求体，避免关闭连接时丢失发给浏览器的 409 提示。
            body = self.rfile.read(size)
            if self.headers.get("X-Harmony-Route") != self.server.route:
                return self.reply(409, {"error": "changed"})
            takes, target = parse_request(body)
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
            known = ("auth", "timeout", "rate_limit", "invalid_score", "unusable", "unsupported")
            return self.reply(502, {"error": exc.code if exc.code in known else "unavailable"})
        except Exception:
            return self.reply(502, {"error": "unavailable"})
        finally:
            self.server.slot.release()
        self.reply(200, {"score": score})


def create_server(port=4173, *, api_key="", provider="gemini", model=None, base_url="", compose=None):
    if provider == "astra":
        model = model or ASTRA_MODEL
        if not re.fullmatch(r"[a-zA-Z0-9._:/-]+", model):
            raise SystemExit("请检查 ASTRA_MODEL。")
        if api_key or base_url:
            base_url = astra_endpoint(base_url)
        destination = urlsplit(base_url).netloc
        compose = compose or partial(composer.compose_astra, base_url=base_url)
    elif provider == "gemini":
        model = model or MODEL
        if not re.fullmatch(r"[a-zA-Z0-9._-]+", model):
            raise SystemExit("请检查 GEMINI_MODEL。")
        destination = "generativelanguage.googleapis.com"
        compose = compose or composer.compose
    else:
        raise ValueError("未知的作曲服务。")
    if api_key and not re.fullmatch(r"[!-~]+", api_key):
        raise SystemExit("请检查模型密钥的格式。")
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.provider = provider
    server.destination = destination
    server.route = secrets.token_hex(16)
    server.api_key = api_key
    server.model = model
    server.compose = compose
    server.slot = BoundedSemaphore(1)
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default=4173, type=int)
    args = parser.parse_args()
    with create_server(args.port, **settings()) as server:
        mode = ("已配置 " + server.provider + "，等待三人授权" if server.api_key else "未配置密钥，仅本机试玩")
        print(f"Harmony · http://127.0.0.1:{server.server_port}/ · {mode}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
