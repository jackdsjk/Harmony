"""公开乐器加载回归。所有网络传输均替换成内存数据。"""

import base64
import hashlib
from io import BytesIO
import struct
import unittest
from unittest.mock import patch
import wave

if __package__:
    from . import instruments
else:
    import instruments


def fixture(width=2):
    # 两轨反相但不等幅，合并后应为正值。前方保留 0.1 秒静音用于检查裁切。
    frame = b"".join((x << (8 * (width - 2))).to_bytes(width, "little", signed=True)
                     for x in (-2000, 8000))
    with BytesIO() as dst:
        with wave.open(dst, "wb") as wav:
            wav.setparams((2, width, 44100, 0, "NONE", "not compressed"))
            wav.writeframes(bytes(4410 * len(frame)) + frame * 44100)
        return dst.getvalue()


class InstrumentTests(unittest.TestCase):
    def setUp(self):
        opener = patch.object(instruments, "build_opener")
        self.open = opener.start().return_value.open
        self.addCleanup(opener.stop)
        cache = patch.object(instruments, "_bank", None)
        cache.start()
        self.addCleanup(cache.stop)
        instruments._sample.cache_clear()
        self.addCleanup(instruments._sample.cache_clear)

    def test_trim_and_mix(self):
        for width in (2, 3):
            data = base64.b64decode(instruments._clip(fixture(width), .5), validate=True)
            with wave.open(BytesIO(data), "rb") as wav:
                self.assertEqual(wav.getparams()[:4], (1, 2, 44100, 22050))
                values = struct.unpack("<22050h", wav.readframes(22050))
            self.assertEqual(values[0], 0)
            self.assertGreater(values[150], 29000)
            self.assertTrue(values[150] > values[-100] > values[-1] == 0)
        self.open.assert_not_called()

    def test_integrity_and_transfer_limits(self):
        self.open.side_effect = lambda *_args, **_kwargs: BytesIO(b"fake")
        with self.assertRaisesRegex(ValueError, "instrument_hash"):
            instruments._download("sample.wav", 4, "0" * 64)
        with patch.object(instruments, "_LIMIT", 3), self.assertRaisesRegex(ValueError, "instrument_limit"):
            instruments._download("sample.wav", 4, "0" * 64)
        with patch.object(instruments, "monotonic", side_effect=[0, 30]), self.assertRaisesRegex(
                ValueError, "instrument_limit"):
            instruments._download("sample.wav", 4, "0" * 64)
        self.assertEqual(instruments._download("sample.wav", 2, hashlib.sha256(b"fa").hexdigest()), b"fa")
        with self.assertRaisesRegex(ValueError, "instrument_hash"):
            instruments._download("sample.wav", 5, hashlib.sha256(b"fake").hexdigest())
        self.assertIsNone(instruments._NoRedirect().redirect_request(None))

    def test_recording_inventory(self):
        specs = instruments._SAMPLES
        self.assertEqual(len({s[3] for s in specs}), len(specs))
        self.assertEqual(len({s[5] for s in specs}), len(specs))
        for name, midi, count in (("kick", 36, 6), ("snare", 38, 3), ("hat", 42, 3)):
            self.assertGreaterEqual(sum(s[:2] == (name, midi) for s in specs), count)
        for _, _, _, _, length, expected in specs:
            self.assertTrue(0 < length <= instruments._LIMIT)
            self.assertRegex(expected, r"^[0-9a-f]{64}$")

    def test_retry_only_missing_file(self):
        data = fixture()
        digest = hashlib.sha256(data).hexdigest()
        samples = (("piano", 48, .5, "Low C.wav", len(data), digest),
                   ("marimba", 72, .5, "High C.wav", len(data), digest))
        failed = True

        def reply(request, timeout):
            url = request.full_url
            self.assertEqual(request.get_header("Range"), f"bytes=0-{len(data) - 1}")
            self.assertTrue(url.startswith("https://raw.githubusercontent.com/sgossner/VCSL/"))
            self.assertIn("%20", url)
            self.assertLessEqual(timeout, 15)
            if failed and url.endswith("High%20C.wav"):
                raise TimeoutError("private")
            return BytesIO(data)

        self.open.side_effect = reply
        with patch.object(instruments, "_SAMPLES", samples):
            with self.assertRaisesRegex(ValueError, "^instruments_unavailable$"):
                instruments.load_bank()
            self.assertEqual(self.open.call_count, 2)
            failed = False
            bank = instruments.load_bank()
            self.assertEqual(bank["piano"][0]["midi"], 48)
            self.assertEqual(bank["marimba"][0]["midi"], 72)
            self.assertIs(instruments.load_bank(), bank)
            self.assertEqual(self.open.call_count, 3)

    def test_partial_bank_keeps_valid_candidates_and_refills_in_manifest_order(self):
        data = fixture()
        digest = hashlib.sha256(data).hexdigest()
        samples = (
            ("kick", 36, .3, "soft.wav", len(data), digest),
            ("kick", 36, .4, "normal.wav", len(data), digest),
            ("kick", 36, .5, "bright.wav", len(data), digest),
            ("hat", 42, .3, "hat.wav", len(data), digest),
        )

        def reply(request, timeout):
            if request.full_url.endswith("soft.wav"):
                return BytesIO(b"bad")
            if request.full_url.endswith("bright.wav"):
                raise TimeoutError("private")
            return BytesIO(data)

        self.open.side_effect = reply
        with patch.object(instruments, "_SAMPLES", samples):
            first = instruments.load_bank()
            self.assertEqual({k: len(v) for k, v in first.items()}, {"kick": 1, "hat": 1})
            self.assertEqual(self.open.call_count, 4)
            self.open.side_effect = lambda *_args, **_kwargs: BytesIO(data)
            full = instruments.load_bank()
            self.assertEqual(self.open.call_count, 6)
            self.assertEqual([s["wav"] for s in full["kick"]], [instruments._clip(data, n) for n in (.3, .4, .5)])
            self.assertIs(first["kick"][0], full["kick"][1])
            self.assertIs(instruments.load_bank(), full)
            self.assertEqual(self.open.call_count, 6)


if __name__ == "__main__":
    unittest.main()
