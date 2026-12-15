"""VCSL 开源乐器。只获取固定清单，不接受请求参数，不写入文件。"""

from array import array
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from hashlib import sha256
from http.client import HTTPException
from io import BytesIO
import struct
import sys
from threading import Lock
from time import monotonic
from urllib.parse import quote
from urllib.request import HTTPRedirectHandler, Request, build_opener
import wave


# Versilian Community Sample Library，CC0 1.0。文件名中的 C3 对应 MIDI 60。
# https://github.com/sgossner/VCSL/blob/c1ea7bcc3c7309650ab0da9d15c9cd1fbc4a4c7e/LICENSE
_BASE = "https://raw.githubusercontent.com/sgossner/VCSL/c1ea7bcc3c7309650ab0da9d15c9cd1fbc4a4c7e/"
_LIMIT = 410_000
_DRUMS = "Membranophones/Struck Membranophones/"
_BARS = "Idiophones/Struck Idiophones/"
_KEYS = "Chordophones/Zithers/Grand Piano, Kawai - Legacy/Sustains/GrandPno_Main_Sus_"
# 鼓组沿用 MIDI 鼓键。同键下是多次独立的实录，网页按每个声音的特征检索。
# 每行是乐器、鼓键或参考音、保留秒数、路径、下载前缀字节数与前缀 SHA-256。
_SAMPLES = (
    ("kick", 36, .85, _DRUMS + "Bass Drum 1/BDrumNew_hit_v3_rr2_Sum.wav",
     220_000, "b8cb5c607d1960981785ca7dc1725660c45b87ab8e8391e6ae873cc4c3427812"),
    ("kick", 36, 1.15, _DRUMS + "Bass Drum 2/bassdrum_hit_mp1.wav",
     263_972, "4fce38df53fc4f44b712d105235c4ec6fa4c67c4ea40f40967e8008f89eb4dbe"),
    ("kick", 36, 1.15, _DRUMS + "Bass Drum 2/bassdrum_hit_ff.wav",
     263_972, "00ab7039b73f0770219105b4317e61c5b1bbdaf9a4065ac37fde1912fec9d0e0"),
    ("kick", 36, .82, _DRUMS + "Bass Drum 3 - Legacy/bdrum3_mp_rr1.wav",
     260_758, "f83513f5e7efb8f9ba7b3c57f3c1c2c53c42119b4c0d63383be2ee2cc87352d4"),
    ("kick", 36, .48, _DRUMS + "Bass Drum 3 - Legacy/bdrum_muted_fff_rr1.wav",
     170_794, "ae99aa596c0199979cadcddb4098e639bb130fa05c50abd2700996394e005fb8"),
    ("kick", 36, .48, _DRUMS + "Bass Drum 3 - Legacy/bdrum_special_sidehit.wav",
     170_794, "e29606d17f4a34352d7b2a58c8d82602003dd0590096aa68bcec3e13c9ec5e4e"),
    ("snare", 38, .65, _DRUMS + "Snare Drum, Modern 1/Snare2_HitSN_v3_rr2_Mid.wav",
     180_000, "61072e1f5dcfc41f7d835a49d4d2b99d362feb5f07ecb0c53cc6865dad6baf64"),
    ("snare", 38, .58, _DRUMS + "Snare Drum, Modern 2/Snare3M_HitSN_v5_rr1_Mid.wav",
     132_868, "e15fd598db1d75aec61a1c608b32b8d94e7b5d36efd4ee18440167d7ce5eb54d"),
    ("snare", 38, .58, _DRUMS + "Snare Drum, Modern 3/Snare4_rimshot_v4_rr1_Mid.wav",
     132_868, "89acec43fe23217587ffbf3ad0d4e64411c8bdb291921c1fe21fbbfed25259bd"),
    ("hat", 42, .5, _BARS + "Hi-Hat Cymbal/HiHat_HitC_v1_rr1_Mid.wav",
     150_000, "ce94d4c00ee633d354f5418da85ff8ecb60d219bfb18dfa55366fd594f439516"),
    ("hat", 42, .4, _BARS + "Hi-Hat Cymbal/HiHat_Close_rr1_Mid.wav",
     101_116, "831527bf884ba3b513d0e83df1cf5f67ad9660ac1ea082a12abebe87e0bedb53"),
    ("hat", 42, .4, _BARS + "Hi-Hat Cymbal/HiHat_HitC_v4_rr1_Mid.wav",
     101_116, "b0ac1777aa6a4afcdba6486c82b945a09c9e35174b5991883cd45e3e4b5f714c"),
    ("marimba", 72, 1.2, _BARS + "Marimba/Marimba_hit_Outrigger_C4_med_01.wav",
     410_000, "10c3a5b38831feec14378043961a00efb8ea84455ae423e545f8f11d82c88476"),
    ("marimba", 83, 1.1, _BARS + "Marimba/Marimba_hit_Outrigger_B4_med_01.wav",
     380_000, "56e103da59c4d32d1c39240ccf3fc8ec9d50e75ec1ddbf676ba1bfb15d05f89d"),
    ("piano", 48, 1.7, _KEYS + "C2_v1_rr1.wav",
     362_000, "c0c628246ed23cf0a1dd8f653f1e00854332f4d15784ae186516e13a9563dff4"),
    ("piano", 60, 1.7, _KEYS + "C3_v1_rr1.wav",
     362_000, "12812080293543097c631ed3af16b9849a6710dad8a295f20b5190a32eb9f690"),
)

_lock = Lock()
_bank = None


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def _download(path, length, expected):
    # 仅传输起音和所需尾音。即使上游忽略 Range，也只读取已校验的前缀长度。
    if not 0 < length <= _LIMIT:
        raise ValueError("instrument_limit")
    deadline = monotonic() + 20
    data = bytearray()
    req = Request(_BASE + quote(path), headers={"Range": f"bytes=0-{length - 1}"})
    with build_opener(_NoRedirect).open(req, timeout=10) as response:
        while len(data) < length:
            chunk = response.read1(min(65536, length - len(data)))
            if monotonic() > deadline:
                raise ValueError("instrument_limit")
            if not chunk:
                break
            data.extend(chunk)
    if len(data) != length or sha256(data).hexdigest() != expected:
        raise ValueError("instrument_hash")
    return data


def _clip(data, seconds):
    with wave.open(BytesIO(data), "rb") as source:
        channels, width, rate = source.getnchannels(), source.getsampwidth(), source.getframerate()
        if channels not in (1, 2) or width not in (2, 3) or rate not in (44100, 48000):
            raise ValueError("instrument_format")
        frames = source.readframes(round(rate * (seconds + .3)))
    # 24 位小端 PCM 跳过最低字节，按声道求和，随后用同一增益缩放为单声道。
    fmt = "<" + ("xh" if width == 3 else "h") * channels
    samples = [sum(frame) for frame in struct.iter_unpack(fmt, frames)]
    peak = max(map(abs, samples), default=0)
    if peak == 0:
        raise ValueError("instrument_silent")
    attack = next(i for i, sample in enumerate(samples) if abs(sample) >= .025 * peak)
    start = max(0, attack - round(rate * .003))
    samples = samples[start:start + round(rate * seconds)]
    gain = .9 * 32767 / peak
    fade_in, fade_out = rate * .0006, rate * .035
    pcm = array("h", (round(x * gain * min(1, i / fade_in, (len(samples) - i - 1) / fade_out))
                      for i, x in enumerate(samples)))
    if sys.byteorder != "little":
        pcm.byteswap()
    output = BytesIO()
    with wave.open(output, "wb") as target:
        target.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        target.writeframes(pcm.tobytes())
    return b64encode(output.getvalue()).decode("ascii")


# 某个文件超时，用户手动重试时只补齐缺少的乐器。
@lru_cache(maxsize=len(_SAMPLES))
def _sample(spec):
    name, midi, seconds, path, length, expected = spec
    return name, {"midi": midi, "wav": _clip(_download(path, length, expected), seconds)}


def load_bank():
    """每种乐器至少加载一个已验证的音源。下一次请求只补齐缺失的候选。"""
    global _bank
    with _lock:
        if _bank is not None:
            return _bank
        bank = {}
        with ThreadPoolExecutor(max_workers=len(_SAMPLES)) as pool:
            jobs = [pool.submit(_sample, spec) for spec in _SAMPLES]
            # 保留清单顺序，网络快慢不会改变伴奏默认音色或同分候选的顺序。
            for job in jobs:
                try:
                    name, sample = job.result()
                except (OSError, HTTPException, ValueError, wave.Error, EOFError, struct.error):
                    continue
                bank.setdefault(name, []).append(sample)
        if any(spec[0] not in bank for spec in _SAMPLES):
            raise ValueError("instruments_unavailable")
        if sum(map(len, bank.values())) == len(_SAMPLES):
            _bank = bank
        return bank
