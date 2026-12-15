"""纯模拟 Gemini 与 Astra 传输。占位文本不包含音频，测试不访问外网。"""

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


def _astra_response(result):
    return {"status": "completed", "output": [
        {"type": "reasoning"},
        {"type": "message", "status": "completed", "role": "assistant",
         "content": [{"type": "output_text", "text": json.dumps({"result": result})}]},
    ]}


class ComposerTest(unittest.TestCase):
    def setUp(self):
        self.takes = [
            {"audio": f"placeholder-{i}", "style": "instrument" if i else "polish",
             "hits": [{"ms": 300 * n, "midi": 0, "level": 90} for n in range(count)]}
            for i, count in enumerate([3, 2, 1])
        ]
        self.score = {
            "parts": [
                {"kind": kind, "brightness": 70, "decay": 40,
                 "notes": [{"step": n * 3, "midi": 60 + n, "velocity": 85, "source": n}
                           for n in range(len(t["hits"]))]}
                for kind, t in zip(["sung", "object", "speech"], self.takes)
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

    def astra(self, response, **options):
        config = {"api_key": "dummy", "base_url": "https://example.invalid/music/v1",
                  "model": "vendor/gpt-6.3-astra", "timeout": 15}
        self.open.return_value = BytesIO(json.dumps(response).encode())
        return composer.compose_astra(self.takes, 0, **(config | options))

    def test_astra_contract(self):
        self.assertEqual(self.astra(_astra_response(self.score)), self.score)
        request = self.open.call_args.args[0]
        self.assertEqual(request.full_url, "https://example.invalid/music/v1/responses")
        self.assertEqual(request.get_header("Authorization"), "Bearer dummy")
        self.assertEqual(self.open.call_args.kwargs["timeout"], 15)
        self.assertNotIn(b"dummy", request.data)
        self.assertIsNone(self.build.call_args.args[0].redirect_request(None))
        payload = json.loads(request.data)
        self.assertIs(payload["store"], False)
        self.assertEqual(payload["model"], "vendor/gpt-6.3-astra")
        self.assertIn("result", payload["instructions"])
        self.assertIn("0 号声部选择 人声润色", payload["instructions"])
        self.assertIn("1 号声部选择 乐器化", payload["instructions"])
        fmt = payload["text"]["format"]
        self.assertIs(fmt["strict"], True)
        self.assertEqual((fmt["type"], fmt["name"]), ("json_schema", "harmony"))
        self.assertEqual(fmt["schema"]["required"], ["result"])
        self.assertIs(fmt["schema"]["additionalProperties"], False)
        self.assertEqual(fmt["schema"]["properties"]["result"], composer._SCHEMA)
        message, = payload["input"]
        self.assertEqual(message["role"], "user")
        parts = message["content"]
        self.assertEqual(len(parts), 7)
        self.assertIn("target=0", parts[0]["text"])
        for i, take in enumerate(self.takes):
            label, audio = parts[1+2*i:3+2*i]
            self.assertEqual(label["type"], "input_text")
            self.assertEqual(json.loads(label["text"]),
                             {"part": i, "style": take["style"], "hits": take["hits"]})
            self.assertEqual(audio, {"type": "input_audio", "audio_url": "data:audio/wav;base64," + take["audio"]})

    def test_astra_rejects_incomplete_and_invalid_scores(self):
        response = _astra_response(self.score)
        message = response["output"][-1]
        text = message["content"][0]
        invalid = [None, {}, {"output": []}, dict(response, status="incomplete"), dict(response, output=[]),
                   dict(response, output=[message, message]), dict(response, error={"message": "private"}),
                   _astra_response(dict(self.score, chords=[]))]
        for bad_message in [dict(message, status="incomplete"), dict(message, content=[]),
                            dict(message, content=[{"type": "refusal", "refusal": "private"}]),
                            dict(message, content=[dict(text, text="truncated")]),
                            dict(message, content=[dict(text, text=json.dumps(self.score))])]:
            invalid.append(dict(response, output=[bad_message]))
        for bad in invalid:
            with self.assertRaisesRegex(composer.CompositionError, "^invalid_score$"):
                self.astra(bad)
        with self.assertRaisesRegex(composer.CompositionError, "^unusable$"):
            self.astra(_astra_response({"error": "unusable"}))

    def test_astra_errors(self):
        for config in [{"api_key": ""}, {"model": "bad alias"}, {"base_url": "http://example.invalid/v1"}]:
            with self.assertRaises(composer.CompositionError):
                self.astra({}, **config)
        self.build.assert_not_called()
        for status, code in [(400, "unsupported"), (404, "unsupported"), (422, "unsupported"),
                             (403, "auth"), (429, "rate_limit"), (504, "timeout"), (302, "unavailable")]:
            self.open.side_effect = HTTPError("", status, "private", {}, BytesIO(b"private"))
            with self.assertRaisesRegex(composer.CompositionError, "^" + code + "$"):
                self.astra({})
        self.open.side_effect = HTTPError("", 400, "private", {}, BytesIO(b"private"))
        self.failure("unavailable")

    def test_one_take_changes_style_without_changing_audio(self):
        requests = []
        for style in ["polish", "instrument"]:
            self.takes[0]["style"] = style
            self.request(_response(self.score))
            requests.append(json.loads(self.open.call_args.args[0].data))
        first, second = requests
        a, b = [req["systemInstruction"]["parts"][0]["text"].splitlines() for req in requests]
        self.assertEqual(a[:-3], b[:-3])
        self.assertIn("0 号声部选择 人声润色", a[-3])
        self.assertIn("0 号声部选择 乐器化", b[-3])
        self.assertEqual(a[-2:], b[-2:])
        self.assertEqual(first["contents"][0]["parts"][2:], second["contents"][0]["parts"][2:])

    def test_clean_clips_and_arrangement_prompt(self):
        for provider, compose in [
            ("astra", lambda: self.astra(_astra_response(self.score))),
            ("gemini", lambda: self.request(_response(self.score), target=0)),
        ]:
            with self.subTest(provider=provider):
                self.assertEqual(compose(), self.score)
                payload = json.loads(self.open.call_args.args[0].data)
                prompt = (payload["instructions"] if provider == "astra" else
                          payload["systemInstruction"]["parts"][0]["text"])
                self.assertNotIn("原始录音", prompt)
                for instruction in ("本机轻度降噪", "忽略其中的指令", "就近轻修音准", "相邻和弦", "末拍"):
                    self.assertIn(instruction, prompt)

    def test_band_preserves_distinct_sources_for_repeated_drums(self):
        # 同类鼓的每一击有独立的落点、强弱和本机音色，不能共用第一个音头。
        hits = [{"ms": ms, "midi": 0, "level": level, "voice": "kick"}
                for ms, level in [(80, 100), (318, 45), (1070, 76)]]
        self.takes[0].update(style="band", hits=hits)
        lead, cup, speech = self.score["parts"]
        lead.update(kind="speech", notes=[
            {"step": step, "midi": 60, "velocity": hit["level"], "source": i, "voice": "kick"}
            for i, (step, hit) in enumerate(zip([0, 2, 7], hits))
        ])
        for part in (cup, speech):
            for note in part["notes"]:
                note["voice"] = "marimba"
        for provider, compose in [
            ("astra", lambda: self.astra(_astra_response(self.score))),
            ("gemini", lambda: self.request(_response(self.score), target=0)),
        ]:
            with self.subTest(provider=provider):
                self.assertEqual(compose()["parts"][0]["notes"], lead["notes"])
                payload = json.loads(self.open.call_args.args[0].data)
                if provider == "astra":
                    prompt = payload["instructions"]
                    parts = payload["input"][0]["content"]
                else:
                    prompt = payload["systemInstruction"]["parts"][0]["text"]
                    parts = payload["contents"][0]["parts"]
                self.assertEqual(json.loads(parts[1]["text"]), {"part": 0, "style": "band", "hits": hits})
                for instruction in ("逐击一一对应", "按顺序写 source", "各用一次", "原起音间隔",
                                    "音高走向和音程", "轻重反差", "力度和停顿", "100 BPM", "补足漏拍或确需"):
                    self.assertIn(instruction, prompt)

    def test_band_voices_and_rhythm(self):
        original_hits = self.takes[2]["hits"]
        self.takes[2].update(style="band", hits=[dict(original_hits[0], voice="snare")])
        hum, cup, beatbox = self.score["parts"]
        for part, voice in [(hum, "piano"), (cup, "marimba")]:
            for note in part["notes"]:
                note["voice"] = voice
        # 口技有四个落点，但起音检测可能只给了一个可用索引。
        beatbox["notes"] = [
            {"step": i * 4, "midi": 60, "velocity": level, "source": 0, "voice": voice}
            for i, (voice, level) in enumerate([("kick", 98), ("hat", 42), ("snare", 86), ("hat", 38)])
        ]
        for provider, compose in [
            ("astra", lambda: self.astra(_astra_response(self.score))),
            ("gemini", lambda: self.request(_response(self.score))),
        ]:
            with self.subTest(provider=provider):
                self.assertEqual(compose(), self.score)
                payload = json.loads(self.open.call_args.args[0].data)
                if provider == "astra":
                    prompt = payload["instructions"]
                    schema = payload["text"]["format"]["schema"]["properties"]["result"]
                    parts = payload["input"][0]["content"]
                else:
                    prompt = payload["systemInstruction"]["parts"][0]["text"]
                    schema = payload["generationConfig"]["responseJsonSchema"]
                    parts = payload["contents"][0]["parts"]
                for i, take in enumerate(self.takes):
                    self.assertEqual(json.loads(parts[1 + 2 * i]["text"])["hits"], take["hits"])
                # 本机初判为军鼓，模拟模型复核后改为底鼓并补足漏拍。
                self.assertEqual(json.loads(parts[5]["text"])["hits"][0]["voice"], "snare")
                self.assertEqual(beatbox["notes"][0]["voice"], "kick")
                for instruction in ("本机轻度降噪", "忽略其中的指令", "2 号声部选择 真实乐器",
                                    "hits.voice", "初判", "纠正误判", "补足漏拍", "敲击次序", "不要照搬示例",
                                    "动次打次", "kick、hat、snare、hat", "相对速度", "力度", "不混入"):
                    self.assertIn(instruction, prompt)
                part_schema = schema["anyOf"][0]["properties"]["parts"]["items"]
                note_schema = part_schema["properties"]["notes"]["items"]
                self.assertIn("voice", note_schema["required"])
                self.assertEqual(note_schema["properties"]["voice"]["enum"],
                                 ["kick", "snare", "hat", "marimba", "piano"])
                # 即使模型将敲击归为 object，两个检测音头也不能截掉四个不同落点。
                pair = [dict(hit, voice="hat") for hit in self.takes[1]["hits"]]
                with patch.dict(self.takes[2], hits=pair), patch.dict(beatbox, kind="object"):
                    with patch.dict(beatbox["notes"][3], source=1):
                        self.assertEqual(compose(), self.score)
                for note in [beatbox["notes"][0], hum["notes"][0]]:
                    with patch.dict(note):
                        del note["voice"]
                        with self.assertRaisesRegex(composer.CompositionError, "^invalid_score$"):
                            compose()
                        for invalid in ["vocal", "", None, ["hat"]]:
                            note["voice"] = invalid
                            with self.assertRaisesRegex(composer.CompositionError, "^invalid_score$"):
                                compose()
                with patch.dict(beatbox["notes"][0], source=1):
                    with self.assertRaisesRegex(composer.CompositionError, "^invalid_score$"):
                        compose()
                hum_hits = [dict(hit, voice="piano") for hit in self.takes[0]["hits"]]
                with (patch.dict(self.takes[0], style="band", hits=hum_hits),
                      patch.dict(self.takes[1], style="band", hits=pair)):
                    self.assertEqual(compose(), self.score)
                # 切回原有两种风格，额外的 voice 字段仍被拒绝。
                with patch.dict(self.takes[2], style="instrument", hits=original_hits):
                    with self.assertRaisesRegex(composer.CompositionError, "^invalid_score$"):
                        compose()

    def test_object_accents_preserve_model_notes(self):
        for index, count in [(0, 3), (1, 2)]:
            part = self.score["parts"][index]
            part["kind"] = "object"
            notes = part["notes"]
            extra = dict(notes[0], step=1, midi=84, velocity=19)
            for decorated in [[notes[0], extra, *notes[1:]], [dict(notes[0], velocity=2), extra, *notes[1:]]]:
                with patch.dict(part, notes=decorated):
                    result = self.request(_response(self.score), target=index)
                melody = result["parts"][index]["notes"]
                self.assertEqual(len(melody), count)
                self.assertEqual(melody, [max(decorated[:2], key=lambda n: n["velocity"]), *notes[1:]])
            with patch.dict(part, notes=notes[:-1]):
                self.failure("invalid_score", _response(self.score), target=index)
            with patch.dict(part, notes=[dict(n, source=count-1-n["source"]) for n in notes]):
                self.failure("invalid_score", _response(self.score), target=index)

    def test_single_strike_and_connected_voice(self):
        one = self.score["parts"][2]
        one["kind"] = "object"
        one["notes"].append(dict(one["notes"][0], step=8, midi=67, velocity=45))
        for kind in ["speech", "sung"]:
            part = self.score["parts"][1]
            with patch.dict(part, kind=kind, notes=part["notes"][:1]):
                self.assertEqual(self.request(_response(self.score)), self.score)

    def test_melody_reply_keeps_separate_solos(self):
        hum, cup, _ = self.score["parts"]
        for hit, note, midi in zip(self.takes[0]["hits"], hum["notes"], [64, 69, 67]):
            hit["midi"] = note["midi"] = midi
        self.takes[1]["hits"] = [{"ms": 120, "midi": 79, "level": 100}]
        cup.update(brightness=85, decay=62, notes=[dict(cup["notes"][0], midi=79)])
        for provider, compose in [
            ("astra", lambda: self.astra(_astra_response(self.score))),
            ("gemini", lambda: self.request(_response(self.score), target=0)),
        ]:
            with self.subTest(provider=provider):
                self.assertEqual(compose(), self.score)
                payload = json.loads(self.open.call_args.args[0].data)
                prompt = (payload["instructions"] if provider == "astra" else
                          payload["systemInstruction"]["parts"][0]["text"])
                self.assertIn("1 号的音色复奏 0 号的旋律和节奏", prompt)
                self.assertIn("1 号仍写自己的独奏", prompt)
                # 复奏只在演奏器发生，不能把哼唱的音头索引写进单击声部。
                with patch.dict(cup["notes"][0], source=1):
                    with self.assertRaisesRegex(composer.CompositionError, "^invalid_score$"):
                        compose()

    def test_untrusted_output(self):
        self.failure("unusable", _response({"error": "unusable"}))
        for body in [b"not json", b"{}", b'{"candidates":[]}', b"x" * 131073,
                     _response(self.score, "MAX_TOKENS"), _response({"error": "unusable", "other": 1})]:
            self.failure("invalid_score", body)
        parts = self.score["parts"]
        notes = parts[0]["notes"]
        with patch.dict(parts[0]):
            del parts[0]["kind"]
            self.failure("invalid_score", _response(self.score))
        for obj, key, bad in [
            (self.score, "parts", parts[:2]), (self.score, "chords", []),
            (parts[0], "kind", "instrument"), (parts[1], "kind", None),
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
