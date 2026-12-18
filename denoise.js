// 仅处理已经选好的单声道片段。工作区随本次调用释放，不跨录音学习噪声。
(() => {
  function clean(raw) {
    const rate = raw.sampleRate, length = raw.length;
    const result = new AudioBuffer({ sampleRate: rate, length, numberOfChannels: 1 });
    const src = raw.getChannelData(0), dst = result.getChannelData(0);
    const size = 2 ** Math.round(Math.log2(rate * .04));
    const hop = size / 4, bins = size / 2 + 1;
    const fft = new window.HarmonyPitch.FFT(size);
    const win = Float32Array.from({ length: size }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / size));
    const frame = new Float32Array(size);
    const spectrum = new Float32Array(2 * size);
    const inverse = new Float32Array(2 * size);
    const power = new Float32Array(bins);
    const floor = new Float32Array(bins);

    function measure(start) {
      for (let i = 0; i < size; i++) frame[i] = (src[start + i] || 0) * win[i];
      fft.realTransform(spectrum, frame);
      for (let k = 0; k < bins; k++) power[k] = spectrum[2*k] ** 2 + spectrum[2*k+1] ** 2;
    }

    // 从整个片段找安静窗，开头就唱或敲也不会把第一声当成底噪。
    const frames = [];
    for (let start = 0; start + size <= length; start += 2 * hop) {
      let energy = 0;
      for (let i = start; i < start + size; i++) energy += src[i] ** 2;
      frames.push({ start, energy });
    }
    frames.sort((a, b) => a.energy - b.energy);
    const quiet = Math.min(20, Math.floor(frames.length * .15));
    if (quiet >= 2 && frames[quiet - 1].energy < frames.at(-1).energy * .18) {
      for (let i = 0; i < quiet; i++) {
        measure(frames[i].start);
        for (let k = 0; k < bins; k++) floor[k] += power[k] / quiet;
      }
    }

    // 邻近频带共享估计，起音快速放行，余响缓慢衰减。保留噪声底限，避免硬门切掉气息。
    const gains = new Float32Array(bins);
    for (let start = hop - size; start < length; start += hop) {
      measure(start);
      for (let k = 0; k < bins; k++) {
        const l = Math.max(0, k - 1), r = Math.min(bins - 1, k + 1);
        const noise = 3.5 * (floor[l] + 2 * floor[k] + floor[r]);
        const signal = power[l] + 2 * power[k] + power[r];
        const target = noise > 0 ? .24 + .76 * signal ** 2 / (signal ** 2 + noise ** 2) : 1;
        gains[k] = Math.max(target, .6 * gains[k] + .4 * target);
        // 缺少可靠噪声参考时，仅削弱低频隆隆声，保留低音哼唱。
        const rolloff = Math.min(1, .12 + .88 * (k * rate / size / 80) ** 2);
        const gain = gains[k] * rolloff;
        spectrum[2*k] *= gain;
        spectrum[2*k+1] *= gain;
      }
      fft.completeSpectrum(spectrum);
      fft.inverseTransform(inverse, spectrum);
      // 四重重叠的 Hann 窗平方和为 1.5，首尾补零，输出与原声逐样本对齐。
      for (let i = Math.max(0, -start); i < Math.min(size, length - start); i++) {
        dst[start + i] += inverse[2*i] * win[i] / 1.5;
      }
    }
    let peak = 0;
    for (const x of dst) peak = Math.max(peak, Math.abs(x));
    if (peak > .985) {
      for (let i = 0; i < length; i++) dst[i] *= .985 / peak;
    }
    return result;
  }

  window.HarmonyDenoise = { clean };
})();
