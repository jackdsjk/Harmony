// 单人润色试听。按每个持续音的中心音准轻调，保留原有颤音、气口和时长。
(() => {
  const smooth = x => x * x * (3 - 2 * x);

  function read(src, at) {
    const i = Math.floor(at);
    return src[i] + (src[i + 1] - src[i]) * (at - i);
  }

  function tune(src, dst, rate, start, hop, pitches, midi) {
    // 至少 160 ms 连续、稳定的浊音才修。音高滑动过大或落在两个音之间时不猜目标。
    if (pitches.length < 9) return;
    const sorted = pitches.slice().sort((a, b) => a - b);
    const trim = Math.floor(sorted.length / 10);
    const spread = 12 * Math.log2(sorted[sorted.length - 1 - trim] / sorted[trim]);
    const center = sorted[Math.floor(sorted.length / 2)];
    const error = midi - (69 + 12 * Math.log2(center / 440));
    if (spread > .55 || Math.abs(error) < .06 || Math.abs(error) > .45) return;
    const change = 2 ** (Math.max(-.24, Math.min(.24, error * .65)) / 12) - 1;

    // 以基频周期为单位累计相位。首尾平分不足一周的相位差，避免与原声反相抵消。
    let cycles = 0;
    for (let k = 1; k < pitches.length; k++) cycles += (pitches[k - 1] + pitches[k]) / 2;
    const total = cycles * hop * change / rate;
    let phase = (Math.round(total) - total) / 2;
    const end = start + (pitches.length - 1) * hop;
    for (let i = start; i < end; i++) {
      const frame = (i - start) / hop;
      const k = Math.floor(frame);
      const hz = pitches[k] + (pitches[k + 1] - pitches[k]) * (frame - k);
      const period = rate / hz;
      // 两个相隔一个周期的读头交叉淡化。采样位置始终在当前时刻附近，节拍不会累积漂移。
      const fraction = phase - Math.floor(phase);
      const at = i + fraction * period;
      const ahead = read(src, at);
      const shifted = ahead + (read(src, at - period) - ahead) * smooth(fraction);
      const wet = smooth(Math.min(1, (i - start) / hop, (end - i) / hop));
      dst[i] = src[i] + (shifted - src[i]) * wet;
      phase += change / period;
    }
  }

  function correct(input, hits) {
    const rate = input.sampleRate;
    const src = input.getChannelData(0);
    const output = new AudioBuffer({ sampleRate: rate, length: src.length, numberOfChannels: 1 });
    const dst = output.getChannelData(0);
    dst.set(src);
    const hop = Math.round(rate * .02);
    let detector;
    for (let i = 0; i < hits.length; i++) {
      const { ms, midi } = hits[i];
      const start = Math.round(rate * ms / 1000);
      const end = i + 1 < hits.length ? Math.round(rate * hits[i + 1].ms / 1000) : src.length;
      if (midi < 40 || midi > 79 || end - start < 12 * hop || window.HarmonyTimbre.ringPitch(input, ms)) continue;
      detector ??= window.HarmonyPitch.PitchDetector.forFloat32Array(2 * hop);
      detector.minVolumeAbsolute = .006;
      const pitches = [];
      // 每 20 ms 取 40 ms 窗，只处理连续可信的帧中心。两端留出至少 20 ms 保护起音与尾韵。
      for (let pos = start + hop; pos + 2 * hop <= end; pos += hop) {
        const [hz, clarity] = detector.findPitch(src.subarray(pos, pos + 2 * hop), rate);
        if (clarity < .92 || !hz || Math.abs(69 + 12 * Math.log2(hz / 440) - midi) > .8) break;
        pitches.push(hz);
      }
      tune(src, dst, rate, start + 2 * hop, hop, pitches, midi);
    }
    return output;
  }

  window.HarmonyRetune = { correct };
})();
