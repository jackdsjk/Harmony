"""从本地文件走通示例页，检查触控、键盘、波形、切换及重开。"""

import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright

URL = (Path(__file__).resolve().parents[1] / "web" / "index.html").as_uri()


def check(browser, width, height):
    errors = []
    page = browser.new_page(
        viewport={"width": width, "height": height},
        is_mobile=width < 600,
        has_touch=True,
        reduced_motion="reduce",
        locale="zh-CN",
    )
    page.set_default_timeout(5000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: errors.append(req.url) if req.url.startswith("http") else None)
    page.add_init_script("""
      window.mediaRequests = 0;
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => {
        window.mediaRequests++; throw new Error("示例页面不能开启麦克风");
      };
    """)
    page.goto(URL)
    page.wait_for_selector('[data-action="record"]')

    def tap(action, suffix=""):
        page.locator(f'[data-action="{action}"]{suffix}').tap()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert page.evaluate("document.documentElement.scrollHeight <= innerHeight + 1")

    page.locator('[data-action="help"]').focus()
    page.keyboard.press("Enter")
    assert page.locator("dialog").is_visible()
    page.keyboard.press("Escape")
    page.wait_for_selector("dialog", state="hidden")
    assert page.evaluate("getComputedStyle(document.querySelector('.performer')).animationName") == "none"
    tap("listen")
    page.wait_for_function("HarmonySound.time() > 0.05")
    tap("listen")
    frozen = page.evaluate("HarmonySound.time()")
    page.wait_for_timeout(100)
    assert frozen == page.evaluate("HarmonySound.time()")
    tap("listen")
    page.wait_for_function("t => HarmonySound.time() > t", arg=frozen)
    tap("record")
    tap("back")
    waves = []
    for _ in range(2):
        tap("record")
        page.wait_for_selector(".wave i")
        waves.append(page.locator(".wave").inner_html())
        tap("next")
    assert waves[0] != waves[1]
    for choice in [0, 1, 0, 1]:
        tap("target", f'[data-id="{choice}"]')
        assert page.locator('[aria-pressed="true"]').get_attribute("data-id") == str(choice)
    tap("record")
    tap("next")
    assert "两下" in page.locator(".description").inner_text()
    tap("back")
    tap("target", '[data-id="0"]')
    tap("record")
    tap("next")
    assert "三下" in page.locator(".description").inner_text()
    tap("restart")
    tap("record")
    tap("reset")
    tap("restart")
    assert page.locator("body").get_attribute("data-person") == "0"
    assert page.locator("#feedback").inner_text() == ""
    assert page.evaluate("window.mediaRequests") == 0
    assert not errors, errors
    print(browser.version, width, height, "通过")
    page.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--webkit", action="store_true", help="改用已安装的 Playwright WebKit")
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.webkit.launch() if args.webkit else pw.chromium.launch(channel="chrome")
        try:
            for size in [(320, 568), (390, 844), (1440, 900)]:
                check(browser, *size)
        finally:
            browser.close()
