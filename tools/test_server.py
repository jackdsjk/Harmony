"""仅用回环 HTTP、内存中的合成 PCM 与模拟作曲函数验证浏览器边界。"""

import base64
import json
import threading
import unittest
import wave
from http.client import HTTPConnection
from io import BytesIO
from unittest.mock import MagicMock, Mock, patch

if __package__:
    from . import server
else:
    import server


def pcm(samples=1600, rate=16000, value=1000):
    buf = BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        wav.writeframes(value.to_bytes(2, "little", signed=True) * samples)
    return base64.b64encode(buf.getvalue()).decode("ascii")


class SettingsTest(unittest.TestCase):
    def settings(self, env, local=""):
        root = MagicMock()
        dotfile = root / ".env"
        dotfile.is_file.return_value = bool(local)
        dotfile.read_text.return_value = local
        with patch.object(server, "ROOT", root), patch.object(server.os, "environ", env):
            return server.settings()

    def test_provider_defaults_and_overrides(self):
        self.assertEqual(self.settings({}), {"provider": "gemini", "api_key": "", "model": server.MODEL})
        local = "GEMINI_API_KEY=old\nGEMINI_MODEL=previous\n"
        gemini = {"provider": "gemini", "api_key": "old", "model": "previous"}
        self.assertEqual(self.settings({}, local), gemini)
        env = {"ASTRA_API_KEY": "placeholder", "ASTRA_BASE_URL": "https://example.invalid/v1"}
        astra = {"provider": "astra", "api_key": "placeholder", "base_url": env["ASTRA_BASE_URL"],
                 "model": "gpt-6.3-astra"}
        self.assertEqual(self.settings(env, local), astra)
        self.assertEqual(self.settings(dict(env, HARMONY_PROVIDER="gemini"), local), gemini)
        self.assertEqual(self.settings({}, "HARMONY_PROVIDER=astra\nASTRA_API_KEY='placeholder'\n"
                                       'ASTRA_BASE_URL="https://example.invalid/v1"\nASTRA_MODEL=vendor/astra'),
                         dict(astra, model="vendor/astra"))
        with self.assertRaises(SystemExit):
            self.settings({"HARMONY_PROVIDER": "other"})

    def test_astra_key_and_endpoint_must_share_source(self):
        key = {"ASTRA_API_KEY": "placeholder"}
        url = {"ASTRA_BASE_URL": "https://example.invalid/v1"}
        for env, local in [(key, "ASTRA_BASE_URL=https://example.invalid/v1"),
                           (url, "ASTRA_API_KEY=placeholder")]:
            with self.assertRaises(SystemExit):
                self.settings(env, local)

    def test_astra_endpoint(self):
        self.assertEqual(server.astra_endpoint("https://EXAMPLE.invalid"), "https://example.invalid/v1")
        self.assertEqual(server.astra_endpoint("https://example.invalid:8443/api.music/v1/"),
                         "https://example.invalid:8443/api.music/v1")
        for url in ["", "http://example.invalid", "https:///v1", "https://example.invalid:65536",
                    "https://example.invalid:0", "https://user:placeholder@example.invalid/v1",
                    "https://.../v1", "https://a..b/v1", "https://-invalid.example/v1",
                    "https://example.invalid/../v1", "https://example.invalid/v1/responses",
                    "https://example.invalid/%2e/v1", "https://example.invalid/v1?key=placeholder",
                    "https://example.invalid/v1#fragment", "https://example.invalid/a b/v1",
                    "https://example.invalid\\@foreign.invalid/v1", "https://example.invalid/v2"]:
            with self.subTest(url=url), self.assertRaises(SystemExit) as err:
                server.astra_endpoint(url)
            self.assertNotIn("placeholder", str(err.exception))

    def test_invalid_settings_rejected_before_binding(self):
        with patch.object(server, "ThreadingHTTPServer") as listener:
            for options in [{"provider": "astra", "api_key": "placeholder"},
                            {"provider": "astra", "model": "invalid model"},
                            {"provider": "gemini", "model": "vendor/astra"},
                            {"api_key": "placeholder\nother"}]:
                with self.assertRaises(SystemExit):
                    server.create_server(0, **options)
            listener.assert_not_called()


class BandInputTest(unittest.TestCase):
    def test_only_band_requires_voice_on_each_hit(self):
        voices = ["hat", "piano", "kick", "snare", "marimba"]
        hits = [{"ms": i * 20, "midi": 60, "level": 90, "voice": voice} for i, voice in enumerate(voices)]
        take = {"audio": pcm(), "style": "band", "hits": hits, "consent": True}
        self.assertEqual(server.validate_take(take)["hits"], hits)
        for style in ["instrument", "polish"]:
            with self.subTest(style=style), self.assertRaises(ValueError):
                server.validate_take(dict(take, style=style))
        for hit in hits:
            with patch.dict(hit):
                del hit["voice"]
                with self.assertRaises(ValueError):
                    server.validate_take(take)
        for change in [{"voice": "vocal"}, {"voice": None}, {"voice": ["hat"]}, {"voice": 1},
                       {"ms": True}, {"midi": 60.5}, {"level": 0}, {"text": "extra"}]:
            with self.subTest(change=change), patch.dict(hits[0], change), self.assertRaises(ValueError):
                server.validate_take(take)


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.compose = Mock(return_value={"groove": "swing"})
        self.start(server.create_server(0, api_key="placeholder", compose=self.compose))
        self.takes = [
            {"audio": pcm(), "style": style, "consent": True,
             "hits": [{"ms": 0, "midi": 0, "level": 1}, {"ms": 99, "midi": 108, "level": 100}]}
            for style in ["polish", "instrument", "polish"]
        ]
        self.payload = {"takes": self.takes, "target": 1}

    def start(self, service):
        self.service = service
        self.host = f"127.0.0.1:{self.service.server_port}"
        thread = threading.Thread(target=self.service.serve_forever, args=(.01,), daemon=True)
        thread.start()
        self.addCleanup(self.service.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.service.shutdown)

    def request(self, status, path="/api/compose", method="POST", headers=None, body=None):
        fields = {"Origin": "http://" + self.host, "Content-Type": "application/json"}
        if method == "POST":
            fields["X-Harmony-Route"] = self.service.route
        fields.update(headers or {})
        fields = {k: v for k, v in fields.items() if v is not None}
        if method == "POST" and body is None:
            body = json.dumps(self.payload).encode()
        conn = HTTPConnection(self.host, timeout=3)
        try:
            conn.request(method, path, body, fields)
            response = conn.getresponse()
            data = response.read()
            self.assertEqual(response.status, status)
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertIsNone(response.getheader("Access-Control-Allow-Origin"))
            self.assertNotIn(b"placeholder", data)
            self.assertNotIn(self.takes[0]["audio"].encode(), data)
            return json.loads(data)
        finally:
            conn.close()

    def test_no_key(self):
        self.service.api_key = ""
        self.assertEqual(self.request(200, "/api/status", "GET"), {"configured": False})
        self.assertEqual(self.request(503), {"error": "unconfigured"})
        self.doCleanups()
        self.start(server.create_server(0, provider="astra", base_url="https://example.invalid/private/v1",
                                        compose=self.compose))
        self.assertEqual(self.request(200, "/api/status", "GET"), {"configured": False})
        self.assertEqual(self.request(503), {"error": "unconfigured"})
        self.compose.assert_not_called()

    def test_access_boundary(self):
        self.assertEqual(self.request(200, "/api/status", "GET"),
                         {"configured": True, "provider": "gemini", "route": self.service.route,
                          "host": "generativelanguage.googleapis.com"})
        for path in ["/.env", "/.git/config", "/../tools/server.py", "/%2e%2e/.env", "/README.md"]:
            self.request(404, path, "GET")
        self.request(403, "/api/status", "GET", {"Host": "foreign.invalid"})
        self.request(403, headers={"Host": "foreign.invalid", "Origin": "http://foreign.invalid"})
        self.request(403, headers={"Origin": "https://foreign.invalid"})
        self.request(403, headers={"Origin": "null"})
        self.request(415, headers={"Content-Type": "text/plain"})
        self.request(415, headers={"Transfer-Encoding": "chunked"})
        self.request(413, headers={"Content-Length": "400001"}, body=b"")
        self.request(400, body=b"{")
        self.compose.assert_not_called()

    def test_instrument_bank_same_origin_only(self):
        path = "/api/instruments"
        headers = {"X-Harmony-Kit": "1"}
        self.service.api_key = ""
        bank = {"kick": [{"midi": 36, "wav": pcm(samples=400, rate=44100)}]}
        with patch.object(server.instruments, "load_bank", return_value=bank) as load:
            for changes in [
                {"X-Harmony-Kit": None}, {"X-Harmony-Kit": "0"}, {"Host": "other.invalid"},
                {"Origin": "null"}, {"Origin": "https://other.invalid"},
                {"Origin": None, "Sec-Fetch-Site": "same-site"},
                {"Origin": None, "Sec-Fetch-Site": "cross-site"},
            ]:
                with self.subTest(changes=changes):
                    self.assertEqual(self.request(403, path, "GET", headers | changes), {"error": "forbidden"})
            self.request(404, path, "POST", headers)
            load.assert_not_called()
            # 浏览器发起同源 GET 可以不带 Origin，不依赖模型密钥或任何录音。
            self.assertEqual(self.request(200, path, "GET", headers | {"Origin": None}), bank)
            load.assert_called_once_with()
            self.assertEqual(self.request(200, path, "GET", headers | {"Sec-Fetch-Site": "same-origin"}), bank)
        self.compose.assert_not_called()

    def test_instrument_scripts_are_served_without_loading_samples(self):
        with patch.object(server.instruments, "load_bank") as load:
            for script in ["profile.js", "match.js", "kit.js", "recognize.js"]:
                conn = HTTPConnection(self.host, timeout=3)
                try:
                    conn.request("GET", "/" + script)
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200)
                    self.assertEqual(response.getheader("Content-Type"), "text/javascript; charset=utf-8")
                    self.assertEqual(response.read(), (server.ROOT / "web" / script).read_bytes())
                finally:
                    conn.close()
            load.assert_not_called()

    def test_instrument_failure_is_private_and_retryable(self):
        headers = {"X-Harmony-Kit": "1"}
        bank = {"hat": [{"midi": 42, "wav": pcm(samples=400, rate=44100)}]}
        failures = [ValueError("placeholder"), RuntimeError("placeholder")]
        with patch.object(server.instruments, "load_bank", side_effect=[*failures, bank]) as load:
            for _ in failures:
                self.assertEqual(self.request(503, "/api/instruments", "GET", headers),
                                 {"error": "instruments_unavailable"})
            self.assertEqual(self.request(200, "/api/instruments", "GET", headers), bank)
            self.assertEqual(load.call_count, 3)
        self.compose.assert_not_called()

    def test_new_service_rejects_old_route_and_browser_configuration(self):
        old_route = self.request(200, "/api/status", "GET")["route"]
        self.doCleanups()
        with patch.object(server.composer, "compose_astra", self.compose):
            self.start(server.create_server(0, api_key="placeholder", provider="astra",
                                            model="vendor/astra", base_url="https://EXAMPLE.invalid:8443/private/v1/"))
        status = self.request(200, "/api/status", "GET")
        self.assertEqual(status, {"configured": True, "provider": "astra", "host": "example.invalid:8443",
                                  "route": self.service.route})
        self.assertTrue(status["route"])
        self.assertNotEqual(old_route, status["route"])
        for route in [None, "", old_route]:
            self.assertEqual(self.request(409, headers={"X-Harmony-Route": route}), {"error": "changed"})
        for extra in [{"base_url": "https://foreign.invalid/v1"}, {"model": "old"}, {"api_key": "user"}]:
            with patch.dict(self.payload, extra):
                self.request(400)
        self.compose.assert_not_called()
        self.assertEqual(self.request(200), {"score": self.compose.return_value})
        expected = [{k: v for k, v in take.items() if k != "consent"} for take in self.takes]
        self.compose.assert_called_once_with(expected, 1, api_key="placeholder", model="vendor/astra",
                                             base_url="https://example.invalid:8443/private/v1", timeout=40)

    def test_consent_for_each_clip(self):
        for take in self.takes:
            for invalid in [False, 1, "true", None]:
                with patch.dict(take, consent=invalid):
                    self.assertEqual(self.request(403), {"error": "consent"})
            with patch.dict(take):
                del take["consent"]
                self.assertEqual(self.request(403), {"error": "consent"})
        self.compose.assert_not_called()

    def test_input_checks(self):
        for bad in [True, -1, 2, "0"]:
            with patch.dict(self.payload, target=bad):
                self.request(400)
        with patch.dict(self.payload, takes=self.takes[:2]):
            self.request(400)
        hit = self.takes[1]["hits"][0]
        for changes in [
            {"style": "raw"}, {"audio": "!!"}, {"audio": "QUJD"},
            {"audio": pcm(159)}, {"audio": pcm(48001)}, {"audio": pcm(rate=44100)},
            {"audio": pcm(value=0)}, {"audio": pcm(value=32767)}, {"audio": pcm(value=-32768)},
            {"filename": "private"}, {"hits": []},
            {"hits": [dict(hit, ms=i) for i in range(7)]}, {"hits": [hit, hit]},
            {"hits": [{"ms": 10}]},
        ]:
            with patch.dict(self.takes[1], changes):
                self.request(400)
        for change in [{"ms": -1}, {"ms": 100}, {"ms": False}, {"level": 0}, {"level": 101},
                       {"midi": 27}, {"midi": 109}, {"midi": 60.5}]:
            with patch.dict(self.takes[1], hits=[dict(hit, **change)]):
                self.request(400)
        self.compose.assert_not_called()

    def test_composition(self):
        self.assertEqual(self.request(200), {"score": self.compose.return_value})
        expected = [{k: v for k, v in take.items() if k != "consent"} for take in self.takes]
        self.compose.assert_called_once_with(expected, 1, api_key="placeholder", model=server.MODEL, timeout=40)

    def test_band_keeps_consent_and_hit_checks(self):
        take = self.takes[1]
        take["style"] = "band"
        with patch.dict(take, consent=False):
            self.assertEqual(self.request(403), {"error": "consent"})
        with patch.dict(take["hits"][0], voice="hat"):
            self.assertEqual(self.request(400), {"error": "input"})
        self.compose.assert_not_called()
        take["hits"][0]["voice"] = "hat"
        take["hits"][1]["voice"] = "kick"
        self.assertEqual(self.request(200), {"score": self.compose.return_value})
        parts, _ = self.compose.call_args.args
        self.assertEqual(parts[1], {k: v for k, v in take.items() if k != "consent"})

    def test_failures_do_not_echo_private_data_or_lock_service(self):
        with self.service.slot:
            self.assertEqual(self.request(429), {"error": "busy"})
        self.compose.assert_not_called()
        secret = "placeholder " + self.takes[0]["audio"]
        for error, code in [(server.composer.CompositionError("timeout"), "timeout"),
                            (server.composer.CompositionError("unsupported"), "unsupported"),
                            (server.composer.CompositionError(secret), "unavailable"),
                            (RuntimeError(secret), "unavailable")]:
            self.compose.side_effect = error
            self.assertEqual(self.request(502), {"error": code})
        self.compose.side_effect = None
        self.request(200)


if __name__ == "__main__":
    unittest.main()
