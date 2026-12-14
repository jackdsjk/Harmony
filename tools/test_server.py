"""仅用回环 HTTP、内存中的合成 PCM 与模拟作曲函数验证浏览器边界。"""

import base64
import json
import threading
import unittest
import wave
from http.client import HTTPConnection
from io import BytesIO
from unittest.mock import Mock, patch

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


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.compose = Mock(return_value={"groove": "swing"})
        self.service = server.create_server(0, api_key="placeholder", compose=self.compose)
        self.host = f"127.0.0.1:{self.service.server_port}"
        thread = threading.Thread(target=self.service.serve_forever, args=(.01,), daemon=True)
        thread.start()
        self.addCleanup(self.service.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.service.shutdown)
        self.takes = [
            {"audio": pcm(), "style": style, "consent": True,
             "hits": [{"ms": 0, "midi": 0, "level": 1}, {"ms": 99, "midi": 108, "level": 100}]}
            for style in ["polish", "instrument", "polish"]
        ]
        self.payload = {"takes": self.takes, "target": 1}

    def request(self, status, path="/api/compose", method="POST", headers=None, body=None):
        fields = {"Origin": "http://" + self.host, "Content-Type": "application/json"}
        fields.update(headers or {})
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
        self.compose.assert_not_called()

    def test_access_boundary(self):
        self.assertEqual(self.request(200, "/api/status", "GET"), {"configured": True})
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

    def test_failures_do_not_echo_private_data_or_lock_service(self):
        with self.service.slot:
            self.assertEqual(self.request(429), {"error": "busy"})
        self.compose.assert_not_called()
        secret = "placeholder " + self.takes[0]["audio"]
        for error, code in [(server.composer.CompositionError("timeout"), "timeout"),
                            (server.composer.CompositionError(secret), "unavailable"),
                            (RuntimeError(secret), "unavailable")]:
            self.compose.side_effect = error
            self.assertEqual(self.request(502), {"error": code})
        self.compose.side_effect = None
        self.request(200)


if __name__ == "__main__":
    unittest.main()
