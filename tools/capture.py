"""录制 Harmony 合成示例。使用独立本机 Chrome，不获取麦克风或桌面。"""

import argparse
import asyncio
import base64
import bisect
import math
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from playwright.async_api import async_playwright
from PIL import Image

HOOK = r"""(() => {
  const connect = AudioNode.prototype.connect;
  let tap, rec, t0, parts = [];
  AudioNode.prototype.connect = function(dst, ...args) {
    const result = connect.call(this, dst, ...args);
    if (dst === this.context.destination && this.context instanceof AudioContext) {
      if (!rec) {
        tap = this.context.createMediaStreamDestination();
        // Keep the recording clock running between notes. Never route this to speakers.
        const silence = this.context.createConstantSource();
        silence.offset.value = 0;
        silence.connect(tap);
        silence.start();
        rec = new MediaRecorder(tap.stream, {
          mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 192000
        });
        rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
        t0 = (performance.timeOrigin + performance.now())/1000;
        // Align against the running audio clock, after Chrome's audio-service warm-up.
        const ctx = this.context, initial = ctx.currentTime;
        setTimeout(() => {
          t0 = (performance.timeOrigin + performance.now())/1000 - (ctx.currentTime-initial);
        }, 1300);
        rec.start(500);
      }
      connect.call(this, tap, args[0] || 0);
    }
    return result;
  };
  window.__exportAudio = async () => {
    if (!rec) throw new Error('No Web Audio destination was connected');
    await new Promise(resolve => {rec.onstop = resolve; rec.stop();});
    const buf = new Uint8Array(await new Blob(parts).arrayBuffer());
    let data = '';
    for (let i=0; i<buf.length; i+=32768) {
      data += String.fromCharCode(...buf.subarray(i,i+32768));
    }
    return {t0, data:btoa(data)};
  };
  window.__taps = [];
  addEventListener('click', e => {
    const b = e.target.closest('[data-action]');
    if (b) window.__taps.push([b.dataset.action, b.dataset.id, (performance.timeOrigin + performance.now())/1000]);
  }, true);
})();"""
NAMES = ["01-home.png", "02-preview.png", "03-choice.png", "04-song.png", "05-walkthrough.mp4"]
W, H, S, FPS = 390, 844, 2, 30


def local(url):
    u = urlsplit(url)
    return (u.scheme in ("http", "https") and u.hostname in ("127.0.0.1", "::1", "localhost")) or (
        u.scheme == "file" and not u.netloc
    )


async def capture(url, stage):
    frames = []
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="chrome", headless=True)
        page = await b.new_page(
            viewport={"width": W, "height": H},
            device_scale_factor=S,
            has_touch=True,
            is_mobile=True,
            locale="zh-CN",
            service_workers="block",
        )
        await page.route("**/*", lambda r: r.continue_() if local(r.request.url) else r.abort())
        await page.add_init_script(HOOK)
        await page.goto(url, wait_until="load")
        await page.evaluate("document.fonts.ready")
        page.set_default_timeout(4000)
        cdp = await page.context.new_cdp_session(page)
        win = await cdp.send("Browser.getWindowForTarget")
        await cdp.send(
            "Browser.setContentsSize", {"windowId": win["windowId"], "width": W * S, "height": H * S}
        )
        await cdp.send(
            "Emulation.setDeviceMetricsOverride",
            dict(
                mobile=True,
                width=W,
                height=H,
                screenWidth=W,
                screenHeight=H,
                deviceScaleFactor=S,
                scale=S,
                dontSetVisibleSize=True,
            ),
        )
        await asyncio.sleep(0.35)

        def frame(info):
            asyncio.create_task(cdp.send("Page.screencastFrameAck", {"sessionId": info["sessionId"]}))
            stamp = info["metadata"]["timestamp"]
            if frames and stamp < frames[-1][0] + 0.014:
                return
            f = stage / f"frame{len(frames):06}.jpg"
            f.write_bytes(base64.b64decode(info["data"]))
            frames.append((stamp, f))

        cdp.on("Page.screencastFrame", frame)

        async def shot(i):
            data = await cdp.send("Page.captureScreenshot", {"format": "png"})
            f = stage / NAMES[i]
            f.write_bytes(base64.b64decode(data["data"]))
            assert Image.open(f).size == (W * S, H * S)

        async def tap(action, idx=None):
            selector = f'[data-action="{action}"]' + (f'[data-id="{idx}"]' if idx is not None else "")
            button = page.locator(selector).first
            await button.wait_for(state="visible")
            point = await button.evaluate("""el=>{
              const r=el.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
              if (el.disabled || !el.contains(document.elementFromPoint(x,y))) throw Error('Hidden '+el.outerHTML);
              return [x,y,window.__taps.length];
            }""")
            await page.touchscreen.tap(point[0] * S, point[1] * S)
            await page.wait_for_function("n=>window.__taps.length>n", arg=point[2], timeout=1500)
            last = await page.evaluate("window.__taps.at(-1)")
            assert last[0] == action and (idx is None or last[1] == str(idx)), (selector, last)
            print(f"{last[2] - frames[0][0]:.3f}s {selector}", flush=True)

        await cdp.send(
            "Page.startScreencast",
            dict(format="jpeg", quality=98, maxWidth=W * S, maxHeight=H * S, everyNthFrame=1),
        )
        await asyncio.sleep(2)
        assert frames and Image.open(frames[0][1]).size == (W * S, H * S)
        assert await page.get_by_text("示例模式", exact=False).is_visible()
        await shot(0)
        await tap("record")
        await asyncio.sleep(2.9)
        await shot(1)
        await tap("next")
        await asyncio.sleep(1.5)
        await tap("record")
        await asyncio.sleep(2.9)
        await tap("next")
        await asyncio.sleep(1)
        await tap("target", 0)
        await asyncio.sleep(5.2)
        await tap("target", 1)
        await asyncio.sleep(1)
        await shot(2)
        await asyncio.sleep(4.2)
        await tap("record")
        await asyncio.sleep(2.9)
        await tap("next")
        await asyncio.sleep(3)
        await shot(3)
        await asyncio.sleep(18.5)
        end = await page.evaluate("(performance.timeOrigin + performance.now())/1000")
        await cdp.send("Page.stopScreencast")
        audio = await page.evaluate("__exportAudio()")
        (stage / "audio.webm").write_bytes(base64.b64decode(audio["data"]))
        await b.close()
    return frames, end, audio["t0"]


def encode(stage, frames, end, audio_start):
    stamps = [x[0] for x in frames]
    duration = end - stamps[0]
    offset = round((audio_start - stamps[0]) * 1000)
    print(f"{len(frames)} frames captured, duration {duration:.3f}s, audio starts {offset}ms", flush=True)
    assert offset >= 0
    cmd = [
        "rtk",
        "proxy",
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-f",
        "image2pipe",
        "-framerate",
        str(FPS),
        "-c:v",
        "mjpeg",
        "-i",
        "pipe:0",
        "-i",
        str(stage / "audio.webm"),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "15",
        "-pix_fmt",
        "yuv420p",
        "-af",
        f"aresample=async=1:first_pts=0,adelay={offset}:all=1,apad",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-t",
        f"{duration:.4f}",
        "-movflags",
        "+faststart",
        str(stage / NAMES[-1]),
    ]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
        prev = None
        for i in range(math.ceil(duration * FPS)):
            stamp = stamps[0] + (i + 0.5) / FPS
            index = bisect.bisect_right(stamps, stamp) - 1
            if index != prev:
                data = frames[index][1].read_bytes()
                prev = index
            proc.stdin.write(data)
        proc.stdin.close()
        if proc.wait():
            raise RuntimeError("ffmpeg failed")
    result = subprocess.run(
        [
            "rtk",
            "proxy",
            "ffmpeg",
            "-hide_banner",
            "-i",
            str(stage / NAMES[-1]),
            "-vn",
            "-af",
            "volumedetect",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        check=True,
        text=True,
    )
    print("\n".join(line for line in result.stderr.splitlines() if "volume:" in line or "Stream #0:" in line))
    assert float(re.search(r"max_volume: ([^ ]+)", result.stderr)[1]) > -60, "No audible signal"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("url")
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    if not local(args.url) or not args.out.is_absolute() or not args.out.is_dir():
        parser.error("请指定本机页面及已存在的素材目录绝对路径")
    if any((args.out / n).exists() for n in NAMES):
        parser.error("目录已有同名文件，不能覆盖原片")
    with tempfile.TemporaryDirectory(prefix="harmony-take-") as temp:
        stage = Path(temp)
        encode(stage, *asyncio.run(capture(args.url, stage)))
        for n in NAMES:
            with (args.out / n).open("xb") as f:
                f.write((stage / n).read_bytes())


if __name__ == "__main__":
    main()
