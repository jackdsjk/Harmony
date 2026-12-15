// 本机乐器试听依据起音、频带和持续音高选乐器，录音及分析结果只在本轮使用。
(() => {
  function spectrum(input) {
    const rate = input.sampleRate, src = input.getChannelData(0);
    const hop = Math.round(rate * .01);
    const size = 2 ** Math.ceil(Math.log2(2 * hop));
    const fft = new window.HarmonyPitch.FFT(size);
    const win = Float32Array.from({ length: 2 * hop }, (_, i) => .5 - .5 * Math.cos(Math.PI * i / hop));
    const frame = new Float32Array(size), bins = new Float32Array(2 * size);
    const frames = [];
    // 每 10 ms 比较一次。各采样率统一看 8 kHz 以内，防止升采样改变镲和鼓的分界。
    // 最后补半窗，避免正好落在片段末尾的一次敲击被 Hann 窗削成静音。
    for (let at = 0; at < Math.min(src.length, rate * 3) + hop; at += hop) {
      for (let i = 0; i < win.length; i++) frame[i] = (src[at - hop + i] || 0) * win[i];
      fft.realTransform(bins, frame);
      let power = 0, bass = 0, hiss = 0, lowMid = 0, mid = 0, peak = 0;
      for (let k = 1; k <= size / 2 && k * rate / size <= 8000; k++) {
        const e = bins[2 * k] ** 2 + bins[2 * k + 1] ** 2;
        power += e;
        peak = Math.max(peak, e);
        const hz = k * rate / size;
        if (hz < 440) bass += e;
        if (hz >= 500 && hz < 800) lowMid += e;
        if (hz >= 800 && hz < 2000) mid += e;
        if (hz > 3400) hiss += e;
      }
      frames.push({ power, bass, hiss, lowMid, mid, tone: peak * size / win.length });
    }
    return { frames, hop };
  }

  function band(frames, start, end) {
    let bass = 0, hiss = 0, tone = 0, power = 0, lowMid = 0, mid = 0;
    for (let i = Math.max(0, start); i < Math.min(end, frames.length); i++) {
      const f = frames[i];
      power += f.power;
      bass += f.bass;
      hiss += f.hiss;
      tone += f.tone;
      lowMid += f.lowMid;
      mid += f.mid;
    }
    return { power, lowMid, mid, bass: bass / (power || 1), hiss: hiss / (power || 1), tone: tone / (power || 1) };
  }

  function onsets(frames, anchors, hopMs) {
    const gate = Math.max(...frames.map(f => f.power)) * .003;
    const starts = [];
    for (let i = 0; i < frames.length; i++) {
      if (frames[i].power <= gate || starts.length && i - starts.at(-1) < 11) continue;
      const a = band(frames, i - 3, i), b = band(frames, i, i + 3);
      // 连读时两拍之间可能没有静音。低频元音和高频擦音相互切换也算新起音。
      const contrast = Math.max(Math.abs(a.bass - b.bass), Math.abs(a.hiss - b.hiss));
      // 爆破音收尾处能量衰减且向低频集中，不把这个变化再算成一击。
      const closing = b.bass > .65 && a.hiss < .5 && b.power < a.power * .48;
      const restart = i > 1 && frames[i - 2].power < gate && frames[i - 1].power < gate && b.power > 12 * gate;
      if (restart || a.power < gate * 2 || b.power > a.power * 5 ||
          (contrast > .52 && b.power > a.power * .06 && !closing)) {
        let at = i;
        while (at < i + 2 && at + 1 < frames.length && frames[at].power < b.power * .12) at++;
        starts.push(at);
      }
    }
    // 连哼时即使音量与明暗接近，也要保留稳定的音高变化。
    for (const hit of anchors) {
      const i = Math.min(frames.length - 1, Math.round(hit.ms / hopMs));
      // 低音鼓的一次下滑可能在尾部稳定到另一个音名。没有再发力就不补一击。
      const earlier = starts.findLast(j => j < i);
      if (earlier != null && hit.midi && hit.midi < 57) {
        const head = band(frames, earlier, earlier + 6);
        const body = band(frames, i, i + 6);
        if (head.bass > .7 && body.bass > .7 && body.power < head.power * .45 &&
            body.power < band(frames, i - 6, i).power) continue;
      }
      if ((!starts.length || hit.midi && band(frames, i, i + 6).tone > .22) &&
          starts.every(start => Math.abs(start - i) >= 12)) starts.push(i);
    }
    return starts.sort((a, b) => a - b);
  }

  // 说出「次」时，起头的高频擦音常比紧接的元音弱十几分贝。
  // 单独找出这类擦音，并把紧跟的元音合并为同一击，避免一个字打两下。
  function syllables(frames, starts) {
    const gate = Math.max(...frames.map(f => f.power)) * .0004;
    const hats = new Set();
    const hiss = f => f && f.power > gate && f.hiss > .57 * f.power;
    for (let i = 0; i < frames.length; i++) {
      if (!hiss(frames[i])) continue;
      let end = i + 1;
      while (hiss(frames[end])) end++;
      if (end - i >= 3 && end - i <= 18) {
        const air = band(frames, i, end);
        const vowel = band(frames, end, end + 10);
        if (vowel.bass > .46 && vowel.tone > .14 && vowel.power / 10 > 4 * air.power / (end - i)) {
          starts = starts.filter(j => j < i - 9 || j > end + 8);
          starts.push(i);
          hats.add(i);
        }
      }
      i = end - 1;
    }
    return { starts: starts.sort((a, b) => a - b), hats };
  }

  function analyze(clean, anchors = window.HarmonyScore.analyze(clean)) {
    const { frames, hop } = spectrum(clean);
    const hopMs = 1000 * hop / clean.sampleRate;
    const { starts, hats } = syllables(frames, onsets(frames, anchors, hopMs));
    const last = Math.max(0, Math.min(2999, Math.floor(clean.duration * 1000) - 1));
    const samples = clean.getChannelData(0);
    // 检测帧标的是窗中心。回看半窗，避免极短敲击刚好在中心之前而被切掉。
    const times = starts.map(i => {
      const center = Math.min(samples.length, i * hop);
      const from = Math.max(0, center - hop);
      let peak = 0;
      for (let j = from; j < Math.min(samples.length, center + hop); j++) peak = Math.max(peak, Math.abs(samples[j]));
      let pos = from;
      while (pos < center && Math.abs(samples[pos]) < peak * .08) pos++;
      const begin = pos > from || center === hop ? pos : center;
      return Math.min(last, Math.floor(begin * 1000 / clean.sampleRate));
    });
    const events = starts.map((i, index) => {
      const ms = times[index];
      const end = starts[index + 1] ?? frames.length;
      const early = band(frames, i, Math.min(i + 9, end));
      const peak = Math.max(...frames.slice(i, end).map(f => f.power));
      const anchor = anchors.find(hit => Math.abs(ms - hit.ms) <= 45);
      const ring = Math.round(window.HarmonyTimbre.ringPitch(clean, ms));
      const bright = frames.slice(i, Math.min(i + 9, end)).filter(f =>
        f.hiss > .72 * f.power && f.power > .04 * peak).length;
      const head = band(frames, i + 1, i + 4).power / 3;
      const rise = band(frames, i + 4, i + 7).power / 3;
      const body = end - i >= 17 ? band(frames, i + 12, i + 17).power / 5 : 0;
      const falling = body < head * .75;
      let voice, midi = 0;
      const nasal = band(frames, i + 9, Math.min(i + 17, end));
      const syllable = hats.size && head > .15 * peak && band(frames, i + 23, Math.min(i + 28, end)).power < peak;
      if (hats.has(i) || ((bright >= 3 || early.hiss > .72) && early.tone < .23)) {
        voice = 'hat';
      } else if (syllable) {
        // 鼻音收尾的低声映射底鼓，爆破声中更强的中频映射军鼓。
        const whole = band(frames, i, end);
        const round = whole.mid < Math.max(whole.power * .025, .8 * whole.lowMid);
        voice = early.bass > .5 && nasal.bass > .65 && round ? 'kick' : 'snare';
      } else if (anchor?.midi && early.tone > .26 &&
          (rise > Math.max(head * 1.2, peak * .16) || (!falling && body > peak * .16))) {
        // 短哼音可能在 150 ms 内结束。渐强的起音仍有别于瞬间达到峰值的敲击。
        voice = 'piano';
        midi = anchor.midi;
      } else if (falling && ring >= 57 && early.tone > .33) {
        voice = 'marimba';
        midi = ring;
      } else {
        voice = early.bass > .64 ? 'kick' : 'snare';
      }
      return { ms, midi, voice, level: Math.sqrt(peak), end: times[index + 1] };
    });
    events.sort((a, b) => b.level - a.level);
    const loudest = events[0].level || 1;
    // 先定每一击的边界，再筛最响的六击。弱音即使落选，也不会串到上一击的音高曲线里。
    return events.slice(0, 6).map(({ ms, midi, voice, level, end }) => {
      const start = Math.round(ms * clean.sampleRate / 1000);
      const stop = end == null ? samples.length : Math.round(end * clean.sampleRate / 1000);
      const profile = window.HarmonyProfile.measure(samples.subarray(start, stop), clean.sampleRate);
      return { ms, midi, voice, level: Math.max(1, Math.round(100 * level / loudest)), profile };
    }).sort((a, b) => a.ms - b.ms);
  }

  window.HarmonyRecognize = { analyze };
})();
