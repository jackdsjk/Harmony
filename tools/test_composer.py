"""纯模拟 Gemini 传输。占位文本不包含音频，测试不访问外网。"""

import json
import unittest
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError, URLError

if __package__:
    from . import composer
else:
    import composer


def _response(score, finish="STOP"):
    candidate = {"finishReason": finish, "content": {"parts": [
        {"thought": True, "text": "ignored"},
        {"text": json.dumps(score)},
    ]}}
    return json.dumps({"candidates": [candidate]}).encode()


class ComposerTest(unittest.TestCase):
    def setUp(self):
        self.takes = [
            {"audio": f"placeholder-{i}", "style": "instrument" if i else "polish",
             "hits": [{"ms": 300 * n, "midi": 0, "level": 90} for n in range(count)]}
            for i, count in enumerate([3, 2, 1])
        ]
        self.score = {
            "parts": [
                {"notes": [{"step": n * 3, "midi": 60 + n, "velocity": 85, "source": n}
                           for n in range(len(t["hits"]))], "brightness": 70, "decay": 40}
                for t in self.takes
            ],
            "chords": [{"root": 48, "mood": "major"} for _ in range(8)],
            "groove": "pulse",
        }
        self.build = self.enter_mock()
        self.open = self.build.return_value.open

    def enter_mock(self):
        stub = patch.object(composer, "build_opener")
        self.addCleanup(stub.stop)
        return stub.start()

    def request(self, body=b"", target=1, model="test"):
        self.open.return_value = BytesIO(body)
        return composer.compose(self.takes, target, api_key="dummy", model=model, timeout=11)

    def failure(self, code, *args, **kwargs):
        with self.assertRaises(composer.CompositionError) as caught:
            self.request(*args, **kwargs)
        self.assertEqual(code, caught.exception.code)
        self.assertEqual(code, str(caught.exception))

    def test_contract(self):
        for target in [1, 0]:
            self.assertEqual(self.request(_response(self.score), target), self.score)
            request = self.open.call_args.args[0]
            self.assertEqual(self.open.call_args.kwargs["timeout"], 11)
            self.assertEqual(request.full_url, "https://generativelanguage.googleapis.com/v1beta/models/test:generateContent")
            self.assertEqual(request.get_header("X-goog-api-key"), "dummy")
            self.assertNotIn(b"dummy", request.data)
            payload = json.loads(request.data)
            self.assertIn("systemInstruction", payload)
            self.assertEqual(payload["generationConfig"]["responseMimeType"], "application/json")
            self.assertIn("responseJsonSchema", payload["generationConfig"])
            self.assertNotIn("thinkingConfig", payload["generationConfig"])
            parts = payload["contents"][0]["parts"]
            self.assertIn(f"target={target}", parts[0]["text"])
            for i, take in enumerate(self.takes):
                self.assertEqual(json.loads(parts[2*i+1]["text"]),
                                 {"part": i, "style": take["style"], "hits": take["hits"]})
                self.assertEqual(parts[2*i+2]["inlineData"], {"mimeType": "audio/wav", "data": take["audio"]})
        self.assertIsNone(self.build.call_args.args[0].redirect_request(None))

    def test_flash_latency_setting(self):
        self.request(_response(self.score), model="gemini-3.6-flash")
        request = self.open.call_args.args[0]
        config = json.loads(request.data)["generationConfig"]
        self.assertEqual(config["thinkingConfig"], {"thinkingLevel": "LOW"})

    def test_untrusted_output(self):
        self.failure("unusable", _response({"error": "unusable"}))
        for body in [b"not json", b"{}", b'{"candidates":[]}', b"x" * 131073,
                     _response(self.score, "MAX_TOKENS"), _response({"error": "unusable", "other": 1})]:
            self.failure("invalid_score", body)
        parts = self.score["parts"]
        notes = parts[0]["notes"]
        for obj, key, bad in [
            (self.score, "parts", parts[:2]), (self.score, "chords", []),
            (self.score, "groove", "noise"), (self.score["chords"][2], "root", 60),
            (parts[1], "brightness", True), (parts[2], "decay", 0),
            (parts[0], "notes", []), (notes[1], "step", 0), (notes[1], "step", 11),
            (notes[0], "midi", 47), (notes[0], "velocity", 101),
            (parts[2]["notes"][0], "source", 1),
        ]:
            with self.subTest(key=key, value=bad), patch.dict(obj, {key: bad}):
                self.failure("invalid_score", _response(self.score))
        notes[0]["text"] = "private"
        self.failure("invalid_score", _response(self.score))

    def test_network_errors(self):
        self.failure("unavailable", model="../other")
        self.build.assert_not_called()
        for status, code in [(302, "unavailable"), (401, "auth"), (403, "auth"),
                             (429, "rate_limit"), (504, "timeout"), (503, "unavailable")]:
            self.open.side_effect = HTTPError("", status, "private", {}, BytesIO(b"private"))
            self.failure(code)
        for error, code in [(URLError(TimeoutError()), "timeout"), (TimeoutError(), "timeout"),
                            (URLError("private"), "unavailable")]:
            self.open.side_effect = error
            self.failure(code)


if __name__ == "__main__":
    unittest.main()
