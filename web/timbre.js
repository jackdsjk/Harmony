// 本机试听。所有处理中间量仅在本次调用中使用，保留原声供切换。
(() => {
  const tau = 2 * Math.PI;

  function outputFor(input, tail) {
    const sampleRate = input.sampleRate;
    const length = Math.round(Math.min(3.5, input.duration + tail) * sampleRate);
    return new AudioBuffer({ numberOfChannels: 1, length, sampleRate });
  }

  function polish(input) {
    const output = outputFor(input, 0.22);
    const src = input.getChannelData(0);
    const dst = output.getChannelData(0);
    const rate = input.sampleRate;
    const low = 1 - Math.exp(-tau * 65 / rate);
    const high = 1 - Math.exp(-tau * 3000 / rate);
    let rumble = 0, body = 0, peak = 0;
    for (let i = 0; i < Math.min(src.length, dst.length); i++) {
      rumble += low * (src[i] - rumble);
      const voice = src[i] - rumble;
      body += high * (voice - body);
      dst[i] = voice + 0.14 * (voice - body);
      peak = Math.max(peak, Math.abs(dst[i]));
    }

    // 限制小声录音的增益，衰减底噪，用两道轻反射保留空间感。
    const gain = Math.min(2.6, 1.05 / Math.max(0.01, peak));
    const floor = Math.max(0.012, peak * 0.04);
    const release = Math.exp(-1 / (rate * 0.045));
    const early = Math.round(rate * 0.033);
    const late = Math.round(rate * 0.071);
    let envelope = 0;
    for (let i = 0; i < dst.length; i++) {
      envelope = Math.max(Math.abs(dst[i]), envelope * release);
      const dry = dst[i] * gain * Math.min(1, envelope / floor);
      const room = (i >= early ? 0.11 * dst[i - early] : 0) +
        (i >= late ? 0.073 * dst[i - late] : 0);
      dst[i] = (0.92 * Math.tanh(dry) + room) * Math.min(1, (dst.length - i) / 128);
    }
    return output;
  }

  // 简化 YIN。短窗内寻找归一化差分的第一个深谷，非周期声音不强判音高。
  function pitchAt(samples, start, rate) {
    const end = Math.min(samples.length, start + Math.round(rate * 0.04));
    const maxLag = Math.min(Math.floor(rate / 80), Math.floor((end - start) / 2));
    let sum = 0, previous = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      let diff = 0;
      for (let i = start; i < end - maxLag; i++) {
        const delta = samples[i] - samples[i + lag];
        diff += delta * delta;
      }
      sum += diff;
      const normalized = sum ? diff * lag / sum : 1;
      if (lag - 1 >= rate / 900 && previous < 0.14 && previous < normalized) {
        return rate / (lag - 1);
      }
      previous = normalized;
    }
    return 0;
  }

  const scale = [60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88];

  function strikes(src, rate) {
    // 降到约 8 kHz 估算基频，起音与响度仍取自原始采样。
    const stride = Math.max(1, Math.round(rate / 8000));
    const mono = new Float32Array(Math.ceil(src.length / stride));
    const hop = Math.round(0.02 * rate);
    const energy = new Float32Array(Math.ceil(src.length / hop));
    for (let i = 0; i < src.length; i++) {
      mono[Math.floor(i / stride)] += src[i] / stride;
      energy[Math.floor(i / hop)] += src[i] * src[i];
    }
    const loudest = Math.max(...energy);
    const threshold = Math.max(hop * 0.003 ** 2, loudest * 0.006);
    const events = [];
    let candidate, stable = 0, quiet = 0;
    for (let frame = 0; frame < energy.length; frame++) {
      const power = energy[frame];
      if (power < threshold) {
        quiet++;
        stable = 0;
        continue;
      }
      const start = frame * hop;
      const last = events.at(-1);
      const attack = !last || quiet >= 2 || power > 4 * energy[frame - 1];
      quiet = 0;
      const hz = pitchAt(mono, Math.floor(start / stride), rate / stride);
      // 哼唱升一个八度后吸附到五声音阶。敲击无稳定音高时由过零率决定音区。
      let crossings = 0;
      if (!hz) {
        for (let i = start + 1; i < Math.min(start + hop, src.length); i++) {
          if (src[i - 1] * src[i] < 0) crossings++;
        }
      }
      const midi = hz ? 81 + 12 * Math.log2(hz / 440) : 60 + 4 * Math.log2(1 + crossings);
      const key = scale.reduce((a, b) => Math.abs(a - midi) <= Math.abs(b - midi) ? a : b);
      stable = hz && key === candidate ? stable + 1 : 1;
      candidate = key;
      const changed = stable >= 3 && key !== last?.key && Math.abs(midi - last.key) > 1.4;
      if ((attack || changed) && (!last || start - last.start >= rate * 0.12)) {
        events.push({ start, key, volume: 0.36 * Math.pow(power / loudest, 0.25) });
        stable = 0;
      }
    }
    return events;
  }

  function instrument(input) {
    const output = outputFor(input, 0.45);
    const dst = output.getChannelData(0);
    const rate = input.sampleRate;
    for (const { start, key, volume } of strikes(input.getChannelData(0), rate)) {
      const angle = tau * 440 * 2 ** ((key - 69) / 12);
      const end = Math.min(dst.length, start + Math.round(rate * 0.83));
      for (let i = start; i < end; i++) {
        const t = (i - start) / rate;
        const phase = t * angle;
        const decay = Math.exp(-5 * t);
        const tone = Math.sin(phase) + 0.36 * decay * Math.sin(2.01 * phase)
          + 0.22 * decay ** 3 * Math.sin(4.08 * phase);
        dst[i] += volume * decay * tone * Math.min(1, t * 500, (end - i) / 256);
      }
    }
    for (let i = 0; i < dst.length; i++) dst[i] = 0.93 * Math.tanh(dst[i]);
    return output;
  }

  window.HarmonyTimbre = { polish, instrument, strikes, pitchAt };
})();
