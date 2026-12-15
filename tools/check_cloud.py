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
from server import create_server


def check(browser, *, gemini=False):
    calls, requests, errors, inputs = [], [], [], []
    styles = ["polish", "instrument", "instrument"]
    relay = "https://relay.example/v1"
    config = {} if gemini else {"provider": "astra", "model": "gpt-6.3-astra", "base_url": relay}

    def model_reply(request, *, timeout):
        # 拦截最终传输，保留服务端真实的音频封装、提示词、请求构造和响应校验。
        payload = json.loads(request.data)
        if gemini:
            assert request.full_url.startswith("https://generativelanguage.googleapis.com/v1beta/models/")
            parts = payload["contents"][0]["parts"]
            instructions = payload["systemInstruction"]["parts"][0]["text"]
        else:
            assert request.full_url == relay + "/responses"
            assert request.get_header("Authorization") == "Bearer fake"
            assert payload["model"] == config["model"] and payload["store"] is False
            assert payload["text"]["format"]["strict"] is True
            parts = payload["input"][0]["content"]
            assert [part["type"] for part in parts] == ["input_text"] + ["input_text", "input_audio"] * 3
            instructions = payload["instructions"]
        target = int(parts[0]["text"].split("target=")[1][0])
        takes = [json.loads(item["text"]) for item in parts[1::2]]
        assert len(takes) == 3 and len(parts) == 7
        fingerprints = []
        for i, take in enumerate(takes):
            style = "人声润色" if take["style"] == "polish" else "乐器化"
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
        if gemini:
            reply = {"finishReason": "STOP", "content": {"parts": [{"text": json.dumps(score)}]}}
            response = {"candidates": [reply]}
        else:
            content = [{"type": "output_text", "text": json.dumps({"result": score})}]
            response = {"status": "completed", "output": [
                {"type": "message", "role": "assistant", "status": "completed", "content": content}
            ]}
        return BytesIO(json.dumps(response).encode())

    with patch.object(composer, "build_opener") as build, create_server(port=0, api_key="fake", **config) as server:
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
                requests.append((req.url, [t.get("consent") is True for t in req.post_data_json["takes"]]))
            route.continue_()

        def state(screen):
            page.wait_for_selector(f'body[data-screen="{screen}"]')
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), screen

        def tap(action, suffix=""):
            page.locator(f'[data-action="{action}"]{suffix}').tap()

        def ask_consent(previous):
            tap("next")
            page.wait_for_selector("dialog[open] [data-action=consent]")
            dialog = page.locator("dialog[open]")
            text = dialog.inner_text().lower()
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
            page.evaluate("""() => {
                const play = HarmonySound.play;
                HarmonySound.play = (buffer, offset) => {
                    window.playedDuration = buffer.duration;
                    return play(buffer, offset);
                };
                const start = AudioBufferSourceNode.prototype.start;
                window.activeSongs = 0;
                AudioBufferSourceNode.prototype.start = function (...args) {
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

            def select_clip():
                page.locator("input[type=file]").set_input_files({
                    "name": "memory.wav", "mimeType": "audio/wav", "buffer": source.getvalue()})
                state("trim")
                slider = page.locator("#clip-start")
                slider.press("End")
                assert float(slider.input_value()) == 1
                tap("use-clip")
                state("preview")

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

            # 从文件选取三音哼唱和单击。两人接力只在本机试听，三人同意后才按模型谱复奏。
            page.reload()
            for i, pitches in enumerate([(261.63, 329.63, 440), (1046.5,)]):
                state("invite")
                pcm = bytearray(32000 * 2)
                for j, hz in enumerate(pitches):
                    for n in range(7200):
                        t = n / 16000
                        value = math.sin(2 * math.pi * hz * t) * math.exp(-(8 if i else 1) * t)
                        struct.pack_into("<h", pcm, 2 * (1600 + j * 9600 + n), int(12000 * value))
                data = BytesIO()
                with wave.open(data, "wb") as wav:
                    wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                    wav.writeframes(pcm)
                page.locator("input[type=file]").set_input_files({
                    "name": "local.wav", "mimeType": "audio/wav", "buffer": data.getvalue()})
                state("preview")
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
            print(browser.version, "Gemini" if gemini else "Astra", "本机模拟云端作曲、盲听与选段流程通过", flush=True)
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
