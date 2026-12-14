"""本机验证三人授权到合奏的流程。仅用合成输入与模拟模型，不留存媒体。"""

import argparse
import math
import struct
import wave
from io import BytesIO
from threading import Thread

from playwright.sync_api import sync_playwright

from check_web import FIXTURE
from composer import CompositionError
from server import create_server


def check(browser):
    calls, requests, errors, inputs = [], [], [], []
    styles = ["polish", "instrument", "instrument"]

    def compose(takes, target, *, api_key, model, timeout):
        calls.append((target, [t["style"] for t in takes]))
        inputs.append([hash(t["audio"]) for t in takes])
        if len(calls) == 1:
            raise CompositionError("timeout")
        return {
            "parts": [
                {"brightness": 55, "decay": 60, "notes": [
                    {"step": i * 4, "midi": midi + i, "velocity": 82, "source": 0}
                    for i in range(count)
                ]}
                for midi, count in [(60, 3), (64, 2), (67, 1)]
            ],
            "chords": [{"root": 48, "mood": "major"}] * 8,
            "groove": "straight",
        }

    with create_server(port=0, api_key="fake", compose=compose) as server:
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
                tap("next")
                page.wait_for_selector("dialog[open] [data-action=consent]")
                if person == 2:
                    page.keyboard.press("Escape")
                    page.wait_for_selector("dialog", state="hidden")
                    state("preview")
                    assert not requests and not calls
                    tap("next")
                    page.wait_for_selector("dialog[open] [data-action=consent]")
                assert not requests and not calls
                tap("consent")

            state("failed")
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
            tap("change")
            tap("target", '[data-id="0"]')
            tap("next")
            state("result")
            assert calls == [(1, styles), (1, styles), (0, styles)]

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
            tap("next")
            page.wait_for_selector("dialog[open] [data-action=consent]")
            assert len(requests) == 3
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
            tap("next")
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
                wav.writeframes(b"".join(struct.pack("<h", int(6000 * math.sin(.13 * i)))
                                         for i in range(64000)))
            for i in range(3):
                page.locator("input[type=file]").set_input_files({
                    "name": "memory.wav", "mimeType": "audio/wav", "buffer": source.getvalue()})
                state("preview")
                tap("next")
                if i == 0:
                    assert "3.0 秒" in page.locator(".take-info").inner_text()
                    tap("local")
            state("result")
            assert "本机音效" in page.locator("#privacy").inner_text()
            assert not page.evaluate("__harmonyTracks.length")
            assert len(requests) == 6 and len(calls) == 6
            assert not errors, errors
            print(browser.version, "本机模拟云端作曲流程通过")
        finally:
            page.close()
            server.shutdown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--webkit", action="store_true")
    args = parser.parse_args()
    with sync_playwright() as pw:
        engine = (pw.webkit.launch() if args.webkit
                  else pw.chromium.launch(channel="chrome", args=["--use-fake-device-for-media-stream"]))
        try:
            check(engine)
        finally:
            engine.close()
