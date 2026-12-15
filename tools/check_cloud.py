"""本机验证三人授权到合奏的流程。仅用合成输入与模拟模型，不留存媒体。"""

import argparse
import base64
import json
import math
import struct
import wave
from io import BytesIO
from threading import Thread
from unittest.mock import patch
from urllib.error import HTTPError

from playwright.sync_api import sync_playwright

from check_web import CHROME_ARGS, FIXTURE
import composer
import instruments
from server import create_server


def synthetic_bank():
    """只在测试进程内合成不同音高的短音，沿用真实接口的 WAV 解码和选音过程。"""
    bank = {}
    rate = 44100
    # 同一 MIDI 鼓键下有不同基频、泛音和衰减，用于比较逐音匹配及手动改选。
    kicks = [(48, 4, .02), (84, 12, .14), (133, 21, .38)]
    for voice, pitches in [("kick", [36] * len(kicks)), ("snare", [38]), ("hat", [42]),
                           ("marimba", [72, 83]), ("piano", [48, 60])]:
        bank[voice] = []
        for index, midi in enumerate(pitches):
            hz, decay, overtone = kicks[index] if voice == "kick" else (440 * 2 ** ((midi - 69) / 12), 15, 0)
            buf = BytesIO()
            with wave.open(buf, "wb") as wav:
                wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
                wav.writeframes(b"".join(struct.pack("<h", round(
                    22000 * (math.sin(2 * math.pi * hz * i / rate) + overtone * math.sin(6 * math.pi * hz * i / rate))
                    * math.exp(-decay * i / rate)
                )) for i in range(rate // 2)))
            bank[voice].append({"midi": midi, "wav": base64.b64encode(buf.getvalue()).decode("ascii")})
    return bank


def beat_input():
    """四个不同强弱和间隔的合成音头，包含低音、擦音和爆破音。"""
    rate = 16000
    pcm = bytearray(rate * 4)
    seed, prev, mid = 39, 0, 0
    for j, start in enumerate((.1, .4, .83, 1.13)):
        for i in range(4000):
            t = i / rate
            seed = seed * 16807 % 2147483647
            noise = seed / 1073741824 - 1
            mid += .5 * (noise - mid)
            if j == 0:
                x = .4 * math.sin(2 * math.pi * 130 * t)
            elif j == 2:
                x = .42 * mid + .22 * math.sin(2 * math.pi * 810 * t)
            else:
                x = (.3 if j == 1 else .18) * (noise - prev)
            prev = noise
            struct.pack_into("<h", pcm, 2 * (round(rate * start) + i),
                             int(30000 * x * math.exp(-11 * t) * min(1, 1000 * t)))
    data = BytesIO()
    with wave.open(data, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    return {"name": "memory.wav", "mimeType": "audio/wav", "buffer": data.getvalue()}


def check_clean_upload(data, part):
    """只检查模拟请求内的能量。前两段带连续 60 Hz 底噪，第三段应从选定的有声区开始。"""
    with wave.open(BytesIO(data), "rb") as wav:
        assert wav.getnchannels() == 1 and wav.getsampwidth() == 2 and wav.getframerate() == 16000
        pcm = memoryview(wav.readframes(wav.getnframes())).cast("h")

    def rms(start):
        window = pcm[start:start + 2400]
        return math.sqrt(sum(value ** 2 for value in window) / len(window))

    if part < 2:
        assert abs(len(pcm) - 38400) <= 1
        # 底噪均方根约 232，哼唱与杯声分别约 7690 和 4270。整体压低音量不能通过。
        assert rms(1200) < 130 and rms(34800) < 130
        assert rms(6000) > (6500 if part == 0 else 3500)
    else:
        assert len(pcm) == 48000 and rms(1200) > 1800


def check(browser, *, gemini=False):
    calls, requests, errors, inputs = [], [], [], []
    verify_clean = False
    styles = ["polish", "instrument", "instrument"]
    relay = "https://relay.example/v1"
    config = {} if gemini else {"provider": "astra", "model": "gpt-6.3-astra", "base_url": relay}

    def validate_hits(take):
        # 曲线、采样候选和手动选择均属于本机演奏，网页和模型请求都应只附带原有字段。
        allowed = {"ms", "midi", "level"}
        if take["style"] == "band":
            allowed.add("voice")
        assert take["hits"] and all(set(hit) == allowed for hit in take["hits"])

    def model_reply(request, *, timeout):
        # 拦截最终传输，保留服务端真实的音频封装、提示词、请求构造和响应校验。
        payload = json.loads(request.data)
        if gemini:
            assert request.full_url.startswith("https://generativelanguage.googleapis.com/v1beta/models/")
            parts = payload["contents"][0]["parts"]
            instructions = payload["systemInstruction"]["parts"][0]["text"]
            schema = payload["generationConfig"]["responseJsonSchema"]
        else:
            assert request.full_url == relay + "/responses"
            assert request.get_header("Authorization") == "Bearer fake"
            assert payload["model"] == config["model"] and payload["store"] is False
            assert payload["text"]["format"]["strict"] is True
            parts = payload["input"][0]["content"]
            assert [part["type"] for part in parts] == ["input_text"] + ["input_text", "input_audio"] * 3
            instructions = payload["instructions"]
            schema = payload["text"]["format"]["schema"]["properties"]["result"]
        target = int(parts[0]["text"].split("target=")[1][0])
        takes = [json.loads(item["text"]) for item in parts[1::2]]
        assert len(takes) == 3 and len(parts) == 7
        assert "本机轻度降噪" in instructions
        band = [i for i, take in enumerate(takes) if take["style"] == "band"]
        part_schema = schema["anyOf"][0]["properties"]["parts"]["items"]
        note_schema = part_schema["properties"]["notes"]["items"]
        assert ("voice" in note_schema["required"]) == bool(band)
        assert ("voice" in note_schema["properties"]) == bool(band)
        assert ("动次打次" in instructions) == bool(band)
        fingerprints = []
        for i, take in enumerate(takes):
            validate_hits(take)
            style = {"polish": "人声润色", "instrument": "乐器化", "band": "真实乐器"}[take["style"]]
            assert f"{i} 号声部选择 {style}" in instructions
            clip = parts[2 * i + 2]
            if gemini:
                assert clip["inlineData"]["mimeType"] == "audio/wav"
                encoded = clip["inlineData"]["data"]
            else:
                prefix, encoded = clip["audio_url"].split(",", 1)
                assert prefix == "data:audio/wav;base64"
            data = base64.b64decode(encoded, validate=True)
            assert data.startswith(b"RIFF") and len(data) <= 96044
            if verify_clean:
                check_clean_upload(data, i)
            fingerprints.append(hash(data))
        calls.append((target, [t["style"] for t in takes]))
        inputs.append(fingerprints)
        if len(calls) == 1:
            raise TimeoutError()
        score = {
            "parts": [
                {"kind": kind, "brightness": 55, "decay": 60, "notes": [
                    {"step": i * 2, "midi": midi + i, "velocity": 82, "source": i}
                    for i in range(len(take["hits"]))
                ]}
                for (kind, midi), take in zip([("sung", 60), ("object", 64), ("object", 67)], takes)
            ],
            "chords": [{"root": 48, "mood": "major"}] * 8,
            "groove": "straight",
        }
        if band:
            hits = takes[0]["hits"]
            assert len(hits) == 4 and hits[1]["level"] > hits[-1]["level"], hits
            assert [hit["voice"] for hit in hits] == ["kick", "hat", "snare", "hat"]
            assert "hits.voice" in instructions
            assert all(abs(h["ms"] - ms) <= 30 for h, ms in zip(hits, (100, 400, 830, 1130)))
            for part in score["parts"]:
                for note in part["notes"]:
                    note["voice"] = "piano" if part["kind"] == "sung" else "marimba"
            score["parts"][band[0]].update(kind="speech", notes=[
                {"step": i * 4, "midi": 60, "velocity": level, "source": i, "voice": voice}
                for i, (voice, level) in enumerate([("kick", 98), ("hat", 42), ("snare", 86), ("hat", 38)])
            ])
        if gemini:
            reply = {"finishReason": "STOP", "content": {"parts": [{"text": json.dumps(score)}]}}
            response = {"candidates": [reply]}
        else:
            content = [{"type": "output_text", "text": json.dumps({"result": score})}]
            response = {"status": "completed", "output": [
                {"type": "message", "role": "assistant", "status": "completed", "content": content}
            ]}
        return BytesIO(json.dumps(response).encode())

    with (patch.object(composer, "build_opener") as build,
          patch.object(instruments, "load_bank", side_effect=synthetic_bank) as load_bank,
          create_server(port=0, api_key="fake", **config) as server):
        build.return_value.open.side_effect = model_reply
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"
        page = browser.new_page(viewport={"width": 320, "height": 568}, is_mobile=True,
                                has_touch=True, permissions=[], reduced_motion="reduce")
        page.set_default_timeout(10000)
        page.on("pageerror", lambda error: errors.append(str(error)))

        def local_only(route):
            req = route.request
            if not req.url.startswith(url):
                errors.append("意外的外部请求")
                return route.abort()
            if req.method == "POST":
                assert req.url == url + "api/compose"
                takes = req.post_data_json["takes"]
                for take in takes:
                    assert set(take) == {"audio", "style", "hits", "consent"}
                    validate_hits(take)
                requests.append((req.url, [t.get("consent") is True for t in takes]))
            route.continue_()

        def state(screen):
            page.wait_for_selector(f'body[data-screen="{screen}"]')
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), screen

        def tap(action, suffix=""):
            page.locator(f'[data-action="{action}"]{suffix}').tap()

        def check_inspection():
            # 跟踪真实播放器收到的数值摘要，不保留录音、输出波形或候选选择。
            page.evaluate("""() => {
                const play = HarmonySound.play;
                window.heard = [];
                window.restorePlay = () => {
                    HarmonySound.play = play;
                    delete window.heard;
                    delete window.restorePlay;
                };
                HarmonySound.play = (buffer, offset) => {
                    const pcm = buffer.getChannelData(0);
                    let energy = 0;
                    for (const x of pcm) energy += x * x;
                    heard.push([buffer.duration, energy]);
                    return play(buffer, offset);
                };
            }""")
            tap("inspect")
            dialog = page.locator("dialog[open]")
            dialog.wait_for()
            assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth+1")
            assert dialog.locator("[data-action=hit]").count() == 4

            def selected(action):
                return dialog.locator(f"[data-action={action}][aria-pressed=true]").get_attribute("data-id")

            def hear(action, choice):
                count = page.evaluate("heard.length")
                tap(action, f'[data-id="{choice}"]')
                assert page.evaluate("heard.length") == count + 1
                duration, energy = page.evaluate("heard.at(-1)")
                assert 0 < duration < 1 and energy > 0
                return energy

            assert selected("hit") == "0" and selected("variant") == "auto"
            original = hear("sample", 0)
            replay = hear("sample", 1)
            assert original != replay
            choices = dialog.locator('[data-action=variant]:not([data-id="auto"])').evaluate_all(
                "els => els.map(el => el.dataset.id)")
            assert len(set(choices)) >= 2
            first = hear("variant", choices[0])
            second = hear("variant", choices[1])
            assert first != second and selected("variant") == choices[1]
            tap("hit", '[data-id="1"]')
            assert selected("hit") == "1"
            tap("hit", '[data-id="0"]')
            assert selected("variant") == choices[1]
            assert hear("variant", "auto") == replay
            assert selected("variant") == "auto"
            assert hear("variant", choices[1]) == second
            dialog.evaluate("""el => {
                window.closedDialog = new Promise(done => el.addEventListener('close', () => done(), {once: true}));
            }""")
            page.keyboard.press("Escape")
            dialog.wait_for(state="hidden")
            assert page.evaluate("""async () => {
                await closedDialog;
                delete window.closedDialog;
                restorePlay();
                return HarmonySound.peaks(8).length === 0;
            }""")
            tap("inspect")
            dialog.wait_for()
            assert selected("variant") == choices[1]
            dialog.locator("[data-action=dismiss]").first.tap()
            dialog.wait_for(state="hidden")
            state("preview")
            assert page.evaluate("localStorage.length === 0 && sessionStorage.length === 0")

        def ask_consent(previous):
            tap("next")
            page.wait_for_selector("dialog[open] [data-action=consent]")
            dialog = page.locator("dialog[open]")
            text = dialog.inner_text().lower()
            assert "降噪" in text and "三段原始声音片段" not in text
            if gemini:
                assert "gemini" in text and "google" in text and "55" in text
                assert "relay.example" not in text and "astra" not in text
            else:
                assert "relay.example" in text and "astra" in text
                assert not any(word in dialog.inner_html().lower() for word in ("google", "gemini", "55 天"))
            assert len(requests) == len(calls) == previous

        def switch_track(action, suffix=""):
            before = page.evaluate("HarmonySound.time()")
            tap(action, suffix)
            after = page.evaluate("""async () => {
                await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                return HarmonySound.time();
            }""")
            assert before <= after < before + 1.5, (action, suffix, before, after)

        try:
            page.route("**/*", local_only)
            page.add_init_script(FIXTURE)
            page.goto(url)
            assert page.evaluate("window.__harmonyFixture === true")
            # 缺少干净片段、混入任一原声、未同意或编码时撤回，都不得发出 HTTP 请求。
            failures = page.evaluate("""async () => {
                const make = () => new AudioBuffer({length:1600, numberOfChannels:1, sampleRate:16000});
                const results = [];
                for (const mode of ['missing', 'raw', 'other', 'refuse', 'revoke']) {
                    const takes = Array.from({length:3}, () =>
                        ({raw:make(), clean:make(), consent:true, style:'polish', hits:[]}));
                    if (mode === 'missing') delete takes[1].clean;
                    if (mode === 'raw') takes[1].clean = takes[1].raw;
                    if (mode === 'other') takes[1].clean = takes[0].raw;
                    if (mode === 'refuse') takes[1].consent = false;
                    const work = HarmonyCloud.compose(takes, 0, new AbortController().signal, {});
                    if (mode === 'revoke') takes[1].consent = false;
                    results.push(await work.then(() => 'sent', error => error.message));
                }
                return results;
            }""")
            assert failures == ["input", "input", "input", "consent", "consent"]
            assert not requests and not calls
            page.evaluate("""() => {
                // 不替换算法。用弱引用确认实际录音经降噪一次，重试和换风格只重用结果。
                window.cleanCount = 0;
                const processed = new WeakSet();
                const clean = HarmonyDenoise.clean;
                HarmonyDenoise.clean = raw => {
                    const output = clean(raw);
                    window.cleanCount++;
                    processed.add(output);
                    return output;
                };
                const play = HarmonySound.play;
                HarmonySound.play = (buffer, offset) => {
                    window.playedDuration = buffer.duration;
                    return play(buffer, offset);
                };
                const start = AudioBufferSourceNode.prototype.start;
                window.activeSongs = 0;
                AudioBufferSourceNode.prototype.start = function (...args) {
                    if (this.context instanceof OfflineAudioContext && this.context.sampleRate === 16000 &&
                        !processed.has(this.buffer)) throw Error('未使用本轮降噪结果');
                    if (this.context instanceof AudioContext && this.buffer?.duration === 19.2) {
                        window.activeSongs++;
                        this.addEventListener('ended', () => window.activeSongs--, {once: true});
                    }
                    return start.apply(this, args);
                };
            }""")
            for person, style in enumerate(styles):
                state("invite")
                if person == 2:
                    tap("target", '[data-id="1"]')
                tap("record")
                state("recording")
                state("preview")
                assert page.evaluate("__harmonyTracks.every(t=>t.readyState==='ended')")
                tap("style", '[data-style="raw"]')
                assert page.locator("[data-action=next]").is_disabled()
                tap("style", f'[data-style="{style}"]')
                if person == 2:
                    tap("audition")
                    assert page.evaluate("window.playedDuration === 4.8")
                    assert not requests and not calls
                ask_consent(0)
                if person == 2:
                    page.keyboard.press("Escape")
                    page.wait_for_selector("dialog", state="hidden")
                    state("preview")
                    assert not requests and not calls
                    ask_consent(0)
                assert not requests and not calls
                tap("consent")

            state("failed")
            assert "等得有点久" in page.locator(".description").inner_text()
            assert calls == [(1, styles)]
            tap("retry")
            state("result")
            assert page.evaluate("window.playedDuration === 19.2")
            page.wait_for_timeout(450)
            for i in range(3):
                suffix = f'[data-id="{i}"]'
                switch_track("solo", suffix)
                assert page.locator('[data-action=solo][aria-pressed=true]').get_attribute("data-id") == str(i)
                switch_track("mix")
                assert not page.locator('[data-action=solo][aria-pressed=true]').count()
                for pressed in ("true", "false"):
                    switch_track("mute", suffix)
                    assert page.locator("[data-action=mute]" + suffix).get_attribute("aria-pressed") == pressed

            # 同一轮的盲听只在本机切换。两段都应是完整合奏，放完短淡出后仅留一个声源。
            tap("compare")
            page.wait_for_selector("dialog[open] [data-action=sample]")
            assert not page.locator("dialog .verdict").is_visible()
            versions = []
            for i in (0, 1):
                tap("sample", f'[data-id="{i}"]')
                page.wait_for_timeout(150)
                assert page.evaluate("window.activeSongs === 1 && window.playedDuration === 19.2")
                versions.append(page.evaluate("HarmonySound.peaks(64)"))
            assert versions[0] != versions[1] and all(any(v) for v in versions)
            tap("vote", '[data-id="2"]')
            verdict = page.locator("dialog .verdict").inner_text()
            assert "AI" in verdict and ("A" in verdict.replace("AI", "") or "B" in verdict)
            page.locator("dialog [data-action=dismiss]").first.tap()
            page.wait_for_selector("dialog", state="hidden")
            state("result")
            assert len(requests) == len(calls) == 2
            assert page.evaluate("localStorage.length === 0 && sessionStorage.length === 0")
            tap("compare")
            tap("sample", '[data-id="1"]')
            page.keyboard.press("Escape")
            page.wait_for_selector("dialog", state="hidden")
            page.wait_for_timeout(150)
            assert page.evaluate("window.activeSongs === 0")

            tap("change")
            tap("target", '[data-id="0"]')
            tap("next")
            state("result")
            assert calls == [(1, styles), (1, styles), (0, styles)]
            assert len(set(inputs[0])) == 3 and inputs[0] == inputs[1] == inputs[2]

            # 只撤回第一位，提前停止重录以确保新旧素材不同。其余两位无需重录。
            tap("reset")
            tap("remove", '[data-id="0"]')
            state("invite")
            assert page.locator("body").get_attribute("data-person") == "0"
            tap("record")
            state("recording")
            page.wait_for_timeout(1050)
            tap("finish")
            state("preview")
            tap("style", '[data-style="polish"]')
            ask_consent(3)
            tap("consent")
            state("invite")
            assert page.locator("body").get_attribute("data-person") == "2"
            tap("next")
            state("result")
            assert len(calls) == 4 and calls[-1] == (0, styles)
            assert inputs[-1][0] != inputs[-2][0] and inputs[-1][1:] == inputs[-2][1:]

            # 调整第一人的风格，三人录音保持完全相同。再次由本人确认。
            tap("restyle")
            tap("edit", '[data-id="0"]')
            state("preview")
            tap("style", '[data-style="instrument"]')
            ask_consent(4)
            tap("consent")
            state("invite")
            tap("next")
            state("result")
            assert calls[-1] == (0, ["instrument"] * 3)
            assert inputs[-1] == inputs[-2]
            assert page.evaluate("window.cleanCount === 4")

            # 已经收到的响应即便在取消后才完成解析，也不应覆盖当前页面。
            page.evaluate("""() => {
                const send = window.fetch;
                window.fetch = async (...args) => {
                    const reply = await send(...args);
                    const body = await reply.text();
                    await new Promise(resolve => {
                        window.deliver = resolve;
                        document.body.dataset.delayed = 'true';
                    });
                    return new Response(body, {status: reply.status, headers: reply.headers});
                };
            }""")
            tap("change")
            tap("target", '[data-id="1"]')
            tap("next")
            state("generating")
            page.wait_for_selector('body[data-delayed="true"]')
            tap("cancel")
            state("preview")
            page.evaluate("""async () => {
                window.deliver();
                await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            }""")
            assert page.locator("body").get_attribute("data-screen") == "preview"
            tap("reset")
            tap("restart")
            state("invite")
            assert page.locator("body").get_attribute("data-person") == "0"
            assert not page.locator("[data-action=reset]").is_visible()
            assert page.evaluate("__harmonyTracks.length === 4 && __harmonyTracks.every(t=>t.readyState==='ended')")
            assert requests == [(url + "api/compose", [True] * 3)] * 6
            assert len(calls) == 6 and calls[-1] == (1, ["instrument"] * 3)

            # 同源服务配置了模型时，用户仍可明确选择全程本机完成。
            page.reload()
            state("invite")
            source = BytesIO()
            with wave.open(source, "wb") as wav:
                wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                # 四秒的输入，第一秒全静音。拖动起点后直接检查选中片段的开头。
                wav.writeframes(bytes(16000 * 2) + b"".join(
                    struct.pack("<h", int(6000 * math.sin(.13 * i))) for i in range(48000)))

            def select_clip(style="polish"):
                page.locator("input[type=file]").set_input_files({
                    "name": "memory.wav", "mimeType": "audio/wav", "buffer": source.getvalue()})
                state("trim")
                slider = page.locator("#clip-start")
                slider.press("End")
                assert float(slider.input_value()) == 1
                tap("use-clip")
                state("preview")
                assert page.locator('[data-style="band"][aria-pressed=true]').count()
                if style != "band":
                    tap("style", f'[data-style="{style}"]')

            for i in range(3):
                select_clip()
                if i == 0:
                    tap("style", '[data-style="raw"]')
                    assert page.evaluate("HarmonySound.peaks(12)[0] > .05")
                    tap("style", '[data-style="polish"]')
                if i == 0:
                    ask_consent(6)
                    assert "3.0 秒" in page.locator(".take-info").inner_text()
                    tap("local")
                else:
                    tap("next")
            state("result")
            assert "本机音效" in page.locator("#privacy").inner_text()
            assert not page.evaluate("__harmonyTracks.length")
            assert len(requests) == 6 and len(calls) == 6
            tap("restart")
            state("invite")
            page.locator("input[type=file]").set_input_files({
                "name": "invalid.wav", "mimeType": "audio/wav", "buffer": b"invalid"})
            state("error")
            tap("cancel")
            state("invite")
            assert not page.locator("[data-action=reset]").is_visible()

            # 编辑第一位时撤回第三位，不能跳过第一位尚未确认的风格与授权。
            page.reload()
            for _ in range(3):
                state("invite")
                select_clip()
                ask_consent(6)
                tap("consent")
            state("result")
            assert len(requests) == len(calls) == 7
            tap("restyle")
            tap("edit", '[data-id="0"]')
            tap("style", '[data-style="raw"]')
            tap("reset")
            tap("remove", '[data-id="2"]')
            state("preview")
            assert page.locator("body").get_attribute("data-person") == "0"
            assert page.locator("[data-action=next]").is_disabled()
            tap("style", '[data-style="instrument"]')
            ask_consent(7)
            tap("consent")
            state("invite")
            assert page.locator("body").get_attribute("data-person") == "2"
            select_clip()
            ask_consent(7)
            tap("consent")
            state("result")
            assert len(requests) == len(calls) == 8
            assert requests == [(url + "api/compose", [True] * 3)] * 8
            assert calls[-1] == (0, ["instrument", "polish", "polish"])

            # 从文件选取带底噪的三音哼唱和单击。两人接力只在本机试听，三人同意后才按模型谱复奏。
            verify_clean = True
            page.reload()
            for i, pitches in enumerate([(261.63, 329.63, 440), (1046.5,)]):
                state("invite")
                pcm = bytearray(38400 * 2)
                for n in range(38400):
                    struct.pack_into("<h", pcm, 2 * n, int(330 * math.sin(2 * math.pi * 60 * n / 16000)))
                for j, hz in enumerate(pitches):
                    for n in range(7200):
                        t = n / 16000
                        value = math.sin(2 * math.pi * hz * t) * math.exp(-(8 if i else 1) * t)
                        pos = 2 * (5600 + j * 9600 + n)
                        noise, = struct.unpack_from("<h", pcm, pos)
                        struct.pack_into("<h", pcm, pos, noise + int(12000 * value))
                data = BytesIO()
                with wave.open(data, "wb") as wav:
                    wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                    wav.writeframes(pcm)
                page.locator("input[type=file]").set_input_files({
                    "name": "local.wav", "mimeType": "audio/wav", "buffer": data.getvalue()})
                state("preview")
                tap("style", '[data-style="polish"]')
                if i:
                    assert page.locator(".player.relay").count() == 1
                    assert page.locator('[data-action="listen"]').get_attribute("aria-label") == "暂停两小节预览"
                    tap("audition")
                    tap("audition")
                    assert "本机试听" in page.locator(".description").inner_text()
                ask_consent(8)
                tap("consent")
            state("invite")
            select_clip()
            ask_consent(8)
            tap("consent")
            state("result")
            assert len(calls) == len(requests) == 9
            page.locator(".timeline input").evaluate("""slider => {
                slider.value = '8.7';
                slider.dispatchEvent(new Event('input'));
            }""")
            assert "第二位 · 复奏旋律" in page.locator(".playing-part").inner_text()
            # 真乐器的加载失败不能隐式切换回人声。等待中撤回、切换都不触发迟到播放。
            verify_clean = False
            page.reload()
            state("invite")
            initial = load_bank.call_count
            beats = beat_input()
            load_bank.side_effect = ValueError("private")
            page.locator("input[type=file]").set_input_files(beats)
            state("preview")
            page.get_by_text("音源加载失败", exact=False).wait_for()
            for action in ("listen", "audition", "next"):
                assert page.locator(f"[data-action={action}]").is_disabled()
            assert load_bank.call_count == initial + 1 and len(requests) == 9
            assert not page.locator(".art.sounding").count()
            load_bank.side_effect = synthetic_bank
            page.evaluate("""() => {
                const send = window.fetch;
                window.fetch = async (...args) => {
                    const response = await send(...args);
                    if (args[0] === '/api/instruments') {
                        await new Promise(resolve => {
                            window.finishKit = resolve;
                            document.body.dataset.delayed = 'true';
                        });
                    }
                    return response;
                };
            }""")
            tap("style", '[data-style="band"]')
            page.wait_for_selector('body[data-delayed="true"]')
            tap("style", '[data-style="clean"]')
            assert page.locator("[data-action=next]").is_disabled()
            tap("style", '[data-style="band"]')
            tap("discard")
            state("invite")
            page.evaluate("async () => { finishKit(); await HarmonyKit.load(); }")
            assert not page.locator(".art.sounding").count()
            assert load_bank.call_count == initial + 2
            for i in range(3):
                state("invite")
                if i == 0:
                    page.locator("input[type=file]").set_input_files(beats)
                    state("preview")
                    detail = page.locator(".description").inner_text()
                    assert "底鼓 · 闭镲 · 军鼓 · 闭镲" in detail, detail
                    assert page.evaluate("document.documentElement.scrollHeight <= innerHeight+1")
                    check_inspection()
                    assert len(requests) == len(calls) == 9 and load_bank.call_count == initial + 2
                    tap("style", '[data-style="raw"]')
                    assert page.locator("[data-action=next]").is_disabled()
                    tap("style", '[data-style="band"]')
                    tap("audition")
                    assert page.locator("[data-action=listen]").get_attribute("aria-label") == "暂停两小节预览"
                else:
                    select_clip("band")
                ask_consent(9)
                tap("consent")
            state("result")
            assert calls[-1] == (0, ["band"] * 3)
            assert len(requests) == len(calls) == 10 and load_bank.call_count == initial + 2
            tap("solo", '[data-id="0"]')
            assert "底鼓、闭镲、军鼓" in page.locator(".description").inner_text()
            tap("restyle")
            tap("edit", '[data-id="1"]')
            tap("style", '[data-style="polish"]')
            ask_consent(10)
            tap("consent")
            state("invite")
            tap("next")
            state("result")
            assert calls[-1] == (0, ["band", "polish", "band"])
            assert len(requests) == len(calls) == 11 and inputs[-1] == inputs[-2]
            if not gemini:
                # 模拟中转拒绝音频、乐谱残缺和服务重启，不允许降级到其他模型。
                with patch.object(build.return_value, "open") as transport:
                    transport.side_effect = HTTPError("", 400, "private", {}, BytesIO())
                    tap("change")
                    tap("next")
                    state("failed")
                    assert "Responses" in page.locator(".description").inner_text()
                    assert transport.call_count == 1
                    transport.side_effect = None
                    transport.return_value = BytesIO(b'{"status":"incomplete"}')
                    tap("retry")
                    state("failed")
                    assert "乐谱不完整" in page.locator(".description").inner_text()
                    assert transport.call_count == 2
                    server.route = "0" * 32
                    tap("retry")
                    state("failed")
                    detail = page.locator(".description").inner_text()
                    assert "已重启或变更" in detail, (detail, transport.call_count, len(requests))
                    assert transport.call_count == 2
                    tap("refresh")
                    state("invite")
                    assert not page.locator("[data-action=reset]").is_visible()
            assert not errors, errors
            print(browser.version, "Gemini" if gemini else "Astra", "逐音对照、切换候选、降噪上传、模拟作曲、盲听与选段通过", flush=True)
        finally:
            page.close()
            server.shutdown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--webkit", action="store_true")
    parser.add_argument("--gemini", action="store_true", help="改用 Gemini 模拟传输，默认测试 Astra 中转")
    args = parser.parse_args()
    with sync_playwright() as pw:
        engine = (pw.webkit.launch() if args.webkit
                  else pw.chromium.launch(channel="chrome", args=CHROME_ARGS))
        try:
            check(engine, gemini=args.gemini)
        finally:
            engine.close()
