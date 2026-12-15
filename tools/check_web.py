"""回归录音与示例流程。浏览器启动前指定合成输入，禁止请求真实设备。"""

import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright

FIXTURE = r"""(() => {
  const tracks = [];
  let ctx;
  async function getUserMedia({audio, video}) {
    if (!audio || video) throw new DOMException('仅支持合成音频', 'NotAllowedError');
    ctx ??= new AudioContext();
    await ctx.resume();
    const input = ctx.createMediaStreamDestination();
    const source = ctx.createBufferSource();
    const rate = 24000;
    source.buffer = ctx.createBuffer(1, 3 * rate, rate);
    const data = source.buffer.getChannelData(0);
    const wave = n => Math.sin(2 * Math.PI * n);
    function note(start, seconds, sample) {
      const at = Math.round(start * rate);
      for (let i = 0; i < seconds * rate; i++) {
        const t = i / rate;
        data[at + i] += sample(t) * Math.min(1, t * 500, (seconds - t) * 100);
      }
    }
    switch (tracks.length % 3) {
      case 0:
        // 三音短哼，包含轻微滑音和自然颤动。
        [261.63, 329.63, 392].forEach((hz, i) => {
          const duration = i === 2 ? .82 : .49;
          note(.23 + .63 * i, duration, t => {
            const phase = hz * t + .2 * Math.exp(-40*t) + .06 * wave(5*t);
            const tone = wave(phase) + .36 * wave(2*phase) + .15 * wave(3*phase);
            return .33 * tone * Math.sin(Math.PI * t / duration) ** .65;
          });
        });
        break;
      case 1:
        [784, 1046.5].forEach((hz, i) => note(.3 + .9 * i, .75, t =>
          .38 * Math.exp(-7*t) * wave(hz*t) + .2 * Math.exp(-20*t) * wave(2.63*hz*t)));
        break;
      case 2:
        [.25, .79, 1.69].forEach(start => {
          [2093, 3520, 2637].forEach((hz, i) => note(start + .043*i, .36, t =>
            .23 * Math.exp(-17*t) * (wave(hz*t) + .51 * wave(1.79*hz*t))));
        });
    }
    tracks.push(...input.stream.getAudioTracks());
    source.connect(input);
    source.start();
    return input.stream;
  }
  Object.defineProperty(navigator, 'mediaDevices', {value: {getUserMedia}});
  window.__harmonyTracks = tracks;
  window.__harmonyFixture = true;
})();"""

URL = (Path(__file__).resolve().parents[1] / "web" / "index.html").as_uri()
# 避免 Chrome 的崩溃报告进程在测试结束后继续占用 Playwright 的管道。
CHROME_ARGS = ["--use-fake-device-for-media-stream", "--disable-crashpad-for-testing"]


def check(browser, width, height, live=False):
    errors = []
    page = browser.new_page(
        viewport={"width": width, "height": height},
        is_mobile=width < 600,
        has_touch=True,
        reduced_motion="reduce",
        locale="zh-CN",
        permissions=[],
    )
    page.set_default_timeout(7500)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: errors.append(req.url) if req.url.startswith("http") else None)
    page.add_init_script(FIXTURE)
    page.goto(URL)
    if not page.evaluate("window.__harmonyFixture === true"):
        raise RuntimeError("合成输入未安装，终止测试")

    def state(name):
        page.wait_for_selector(f'body[data-screen="{name}"]')
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert page.evaluate("document.documentElement.scrollHeight <= innerHeight+1")

    def tap(action, suffix=""):
        page.locator(f'[data-action="{action}"]{suffix}').tap()

    def release():
        page.wait_for_function("__harmonyTracks.every(t=>t.readyState==='ended')")

    def record():
        tap("record")
        if live:
            state("recording")
        state("preview")
        release()

    def reset():
        tap("reset")
        tap("restart")
        state("invite")
        assert page.locator("body").get_attribute("data-person") == "0"

    state("invite")
    page.locator('[data-action="help"]').focus()
    page.keyboard.press("Enter")
    assert page.locator("dialog").is_visible()
    page.keyboard.press("Escape")
    page.wait_for_selector("dialog", state="hidden")
    assert page.evaluate("getComputedStyle(document.querySelector('.performer')).animationName") == "none"
    if live:
        record()
    else:
        tap("demo")
        state("preview")
    page.wait_for_function("HarmonySound.time() > .05")
    tap("listen")
    frozen = page.evaluate("HarmonySound.time()")
    page.wait_for_timeout(100)
    assert frozen == page.evaluate("HarmonySound.time()")
    tap("listen")
    page.wait_for_function("t=>HarmonySound.time()>t", arg=frozen)
    waves = set()
    assert not page.locator('[data-style="band"]').count()
    for style in ("polish", "raw", "clean", "instrument"):
        tap("style", f'[data-style="{style}"]')
        page.wait_for_selector(".player i[style]")
        if style != "clean":
            waves.add(page.locator(".wave").inner_html())
        for action in ("next", "audition"):
            assert page.locator(f"[data-action={action}]").is_disabled() == (style in ("raw", "clean"))
        state("preview")
        assert page.locator("[data-style][aria-pressed=true]").get_attribute("data-style") == style
    assert len(waves) == 3
    tap("next")
    tap("listen")
    record()
    if not live:
        # 单次杯响与哼唱自动接力。原声和单听仍然可用，不会把两人的预览当作下一段素材。
        assert page.locator(".player.relay").count() == 1
        assert "杯子" in page.locator("h1").inner_text()
        page.wait_for_selector("#singer0.live")
        tap("audition")
        assert not page.locator(".player.relay").count()
        tap("audition")
        assert page.locator(".player.relay").count() == 1
        tap("style", '[data-style="raw"]')
        assert not page.locator(".player.relay").count()
        assert page.locator("[data-action=audition]").is_disabled()
        tap("style", '[data-style="instrument"]')
        assert page.locator(".player.relay").count() == 1
        if width == 390:
            page.wait_for_selector("#singer1.live")
            assert 2.4 <= page.evaluate("HarmonySound.time()") < 4.8
    else:
        assert not page.locator(".player.relay").count()
    tap("next")
    state("invite")
    for choice in [1, 0, 1]:
        tap("target", f'[data-id="{choice}"]')
        assert page.locator("[data-id][aria-pressed=true]").get_attribute("data-id") == str(choice)
    record()
    tap("next")
    state("result")
    assert "第二位" in page.locator(".description").inner_text()
    page.wait_for_selector("#singer0.live")
    tap("mute", '[data-id="0"]')
    assert not page.locator("#singer0.live").count()
    tap("mix")
    seek = page.locator(".timeline input")
    seek.press("PageUp")
    page.wait_for_function("HarmonySound.time()>=1")
    tap("listen")
    seek.press("Home")
    seek.press("ArrowRight")
    assert seek.input_value() == "0.1"
    tap("listen")
    tap("change")
    for choice in [0, 1, 0, 1, 0]:
        tap("target", f'[data-id="{choice}"]')
        tap("audition")
        assert ("第二位" if choice else "第一位") in page.locator(".description").inner_text()
    tap("next")
    state("result")
    assert "第一位" in page.locator(".description").inner_text()
    if width == 390 and not live:
        tap("blind")
        assert not page.locator(".playing-part").is_visible()
        assert not page.locator(".tracks").is_visible()
        tap("blind")
        for at, active in [(0.3, [0]), (2.7, [1]), (5.1, [2]), (7.5, [0]), (8.7, [1]),
                           (9.9, [0]), (12.3, [2]), (14.7, [0, 1, 2]), (17.1, []), (18.75, [0, 1, 2])]:
            page.wait_for_function("t=>HarmonySound.time()>=t", arg=at)
            ids = page.locator(".performer.live").evaluate_all("els=>els.map(el=>el.id).sort()")
            assert ids == ["singer" + str(i) for i in active], (at, ids)
            if at == 8.7:
                assert "第二位 · 复奏旋律" in page.locator(".playing-part").inner_text()
        page.wait_for_selector('.art.sounding', state="detached")
        assert page.evaluate("HarmonySound.time() === 19.2")
        tap("listen")
        page.wait_for_function("HarmonySound.time() < 1")
    assert page.evaluate("__harmonyTracks.length") == (3 if live else 0)
    tap("restart")
    state("invite")
    assert not page.locator("[data-action=reset]").is_visible()

    if live:
        # 手动提前结束、重录、取消及切到后台。
        tap("record")
        state("recording")
        page.wait_for_timeout(950)
        tap("finish")
        state("preview")
        release()
        tap("discard")
        state("invite")
        tap("record")
        state("recording")
        tap("cancel")
        release()
        tap("record")
        state("recording")
        page.evaluate("""() => {
          Object.defineProperty(document,'hidden',{value:true, configurable:true});
          document.dispatchEvent(new Event('visibilitychange'));
          delete document.hidden;
        }""")
        state("invite")
        release()

        # 取消后才拿到权限，也要回收迟到的输入流。
        page.evaluate("""() => {
          const devices = navigator.mediaDevices;
          window.synthetic = devices.getUserMedia;
          devices.getUserMedia = params => new Promise(resolve => {
             window.allowLater = () => resolve(synthetic(params));
          });
        }""")
        tap("record")
        page.wait_for_function("typeof allowLater==='function'")
        tap("cancel")
        count = page.evaluate("__harmonyTracks.length")
        page.evaluate("allowLater()")
        page.wait_for_function("n=>__harmonyTracks.length>n", arg=count)
        release()
        state("invite")
        page.evaluate("""() => {
          navigator.mediaDevices.getUserMedia = async () => {
            const ctx = new AudioContext();
            await ctx.resume();
            const out = ctx.createMediaStreamDestination();
            const zero = ctx.createConstantSource();
            zero.offset.value = 0;
            zero.connect(out);
            zero.start();
            __harmonyTracks.push(...out.stream.getTracks());
            return out.stream;
          };
        }""")
        tap("record")
        state("recording")
        page.wait_for_timeout(950)
        tap("finish")
        state("error")
        release()
        assert "没听清" in page.locator(".description").inner_text()
        page.evaluate("""() => {
          navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException('denied','NotAllowedError');
          };
        }""")
        tap("record")
        state("error")
        assert "允许麦克风" in page.locator(".description").inner_text()
    tap("demo")
    state("preview")
    reset()
    release()
    assert not errors, errors
    assert not page.locator("#feedback").inner_text()
    print(browser.version, width, height, "合成输入录音" if live else "免录音示例", "通过", flush=True)
    page.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--webkit", action="store_true", help="使用 Playwright WebKit")
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = (
            pw.webkit.launch()
            if args.webkit
            else pw.chromium.launch(channel="chrome", args=CHROME_ARGS)
        )
        try:
            for size in [(320, 568), (390, 844), (1440, 900)]:
                check(browser, *size)
            check(browser, 390, 844, live=True)
        finally:
            browser.close()
