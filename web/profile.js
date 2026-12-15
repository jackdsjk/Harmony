// 单次发声或单个乐器的声音特征。只返回音高、响度曲线和摘要，不保留原始波形。
(() => {
  const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

  // 以 5 ms 能量窗寻找起音、有效尾音。按峰值设门限，不把下一击之前的空拍算进时长。
  function levels(samples, rate) {
    const hop = Math.max(1, Math.round(rate * .005));
    const power = new Float32Array(Math.ceil(samples.length / hop));
    for (let i = 0; i < samples.length; i++) power[Math.floor(i / hop)] += samples[i] ** 2;
    const peak = Math.max(0, ...power);
    if (!Number.isFinite(peak) || peak < 1e-12) return null;
    const floor = power.slice().sort()[Math.floor(power.length * .15)];
    const gate = Math.max(.001 * peak, Math.min(.015 * peak, 4 * floor));
    let end = power.length;
    // 片段恰好切在下一击前时，降噪窗可能带入极短的微弱预响。
    // 仅在它前面已有 30 ms 空拍时忽略，连奏和正常余响保持原长。
    if (end > 10 && power[end - 1] < peak * .04 && power[end - 2] < peak * .04 &&
        power.subarray(end - 8, end - 2).every(x => x < gate)) end -= 2;
    while (power[end - 1] < gate) end--;
    const length = Math.min(samples.length, end * hop);
    // 前后平滑抑制低频本身的周期起伏。取第一个接近峰值的位置以免稳态音误报为慢起音。
    const smoothed = power.slice(0, end).map((p, i) => Math.sqrt((2 * p +
      (power[i - 1] || 0) + (power[i + 1] || 0)) / 4));
    const high = Math.max(...smoothed);
    const attack = smoothed.findIndex(x => x >= high * .92) * hop / rate;
    const count = clamp(Math.ceil(length / (rate * .012)) + 1, 2, 129);
    const envelope = Array.from({ length: count }, (_, i) => {
      const at = i * (end - 1) / (count - 1);
      const pos = Math.floor(at), next = Math.min(end - 1, pos + 1);
      return (smoothed[pos] + (smoothed[next] - smoothed[pos]) * (at - pos)) / high;
    });
    const maximum = Math.max(...envelope);
    if (maximum) for (let i = 0; i < count; i++) envelope[i] /= maximum;
    return { length, attack, envelope };
  }

  function spectrum(samples, rate, length) {
    const width = Math.min(length, Math.round(.042 * rate));
    const size = 2 ** Math.ceil(Math.log2(2 * width));
    const fft = new window.HarmonyPitch.FFT(size);
    const windowing = Float32Array.from({ length: width }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / width));
    const frame = new Float32Array(size), bins = new Float32Array(2 * size);
    const step = rate / size;
    const power = new Float32Array(Math.min(size / 2, Math.floor(8000 / step)) + 1);
    const weights = Float32Array.from(power, (_, k) => Math.log1p(k * step / 250) / Math.log(33));
    // 周期检测只看低中频。降到约 16 kHz，频谱和明暗仍在原始采样率上计算。
    const stride = Math.max(1, Math.floor(rate / 14500));
    const mono = new Float32Array(Math.ceil(length / stride));
    for (let i = 0; i < length; i++) mono[Math.floor(i / stride)] += samples[i] / stride;
    const periodWidth = Math.floor(width / stride);
    // 低音用长窗，快速下滑的鼓头另用 21 ms 短窗，以免起音被平均到后面的低频。
    const { PitchDetector } = window.HarmonyPitch;
    const detector = PitchDetector.forFloat32Array(periodWidth);
    const transient = PitchDetector.forFloat32Array(Math.floor(periodWidth / 2));
    detector.clarityThreshold = transient.clarityThreshold = .96;
    let total = 0, low = 0, color = 0, tonal = 0;

    function read(at) {
      const start = clamp(at - Math.floor(width / 2), 0, length - width);
      for (let i = 0; i < width; i++) frame[i] = samples[start + i] * windowing[i];
      fft.realTransform(bins, frame);
      let energy = 0, peak = 1;
      for (let k = 1; k < power.length; k++) {
        const p = bins[2 * k] ** 2 + bins[2 * k + 1] ** 2;
        power[k] = p;
        energy += p;
        color += p * weights[k];
        if (k * step < 280) low += p;
        if (p > power[peak]) peak = k;
      }
      if (!energy) return 0;
      total += energy;
      // Hann 窗下单一共振峰的能量集中度。真实底鼓的非整数泛音使纯周期检测常误判。
      const focus = Math.min(1, power[peak] * 1.5 * size / (width * energy));
      const from = Math.floor(start / stride);
      const [fundamental, clarity] = detector.findPitch(mono.subarray(from, from + periodWidth), rate / stride);
      const repeated = clarity >= .8 && fundamental >= 37 && fundamental <= 4200 &&
        width * fundamental / rate >= 1.55;
      tonal += energy * (repeated ? clarity : focus);
      // 在首帧内仅对快速下滑、音高足够高的低频鼓体采用短窗。
      if (start === 0 && width >= rate * .041 && peak * step < 200 && focus > .45 && clarity < .96) {
        const [fast, quality] = transient.findPitch(mono.subarray(0, transient.inputLength), rate / stride);
        if (quality > .81 && fast > 78 && fast < 210 && fast < peak * step * 1.65) return fast;
      }
      // 强二次泛音下，优先采用周期检测的基频。排除窗长附近的伪周期。
      if (repeated) {
        const harmonic = n => power[Math.round(n * fundamental / step)] > .02 * power[peak];
        if (harmonic(1)) return fundamental;
        // 钢琴的基频可能弱于泛音。相邻谐波同时存在，才采信这个较低的基频。
        for (let n = 2; n <= 6; n++) {
          if (harmonic(n) && harmonic(n + 1)) return fundamental;
        }
      }
      if (focus < .34 || peak === power.length - 1) return 0;
      const left = power[peak - 1], mid = power[peak], right = power[peak + 1];
      const offset = .5 * (left - right) / (left - 2 * mid + right);
      let hz = (peak + offset) * step;
      // 高频乐器每个周期只有几个采样点，周期检测会失准。半频确有分立谱峰时校正八度。
      if (hz > 1000) {
        const half = Math.round(hz / (2 * step));
        if (power[half] > .08 * mid && power[half] > Math.max(power[half - 2], power[half + 2])) hz /= 2;
      }
      return hz >= 37 && hz <= 4200 && hz * width / rate >= 1.55 ? hz : 0;
    }

    function summary() {
      const ratio = v => total ? clamp(v / total, 0, 1) : 0;
      return { brightness: ratio(color), bass: ratio(low), tonality: ratio(tonal) };
    }
    return { read, summary };
  }

  function measure(samples, rate) {
    const level = levels(samples, rate);
    if (!level) {
      return { duration: 0, attack: 0, brightness: 0, bass: 0, tonality: 0,
        hz: 0, pitches: [0, 0], envelope: [0, 0] };
    }
    const { length, attack, envelope } = level;
    // 极短点击在窗中心补齐两侧的静音，只测明暗与低频占比，避免把首个样本乘成零。
    if (length < .008 * rate) {
      const padded = new Float32Array(Math.round(.016 * rate));
      padded.set(samples.subarray(0, length), Math.floor((padded.length - length) / 2));
      const frame = spectrum(padded, rate, padded.length);
      frame.read(0);
      return { duration: length / rate, attack, ...frame.summary(), tonality: 0,
        hz: 0, pitches: [0, 0], envelope };
    }
    const { read, summary } = spectrum(samples, rate, length);
    const pitches = envelope.map((volume, i) =>
      volume < .04 ? 0 : read(Math.round(i * length / (envelope.length - 1))));
    const features = summary();
    // 同一击中仅有一帧跳出相邻两帧的音域，常是泛音突然成为最强峰。
    for (let i = 1; i + 1 < pitches.length; i++) {
      const a = pitches[i - 1], b = pitches[i + 1], x = pitches[i];
      if (a && b && x && Math.max(a, b) < 1.2 * Math.min(a, b) &&
          (x > 1.35 * Math.max(a, b) || x < .74 * Math.min(a, b))) pitches[i] = Math.sqrt(a * b);
    }
    const voiced = pitches.filter(Boolean).sort((a, b) => a - b);
    const hz = features.tonality >= .2 && voiced.length >= Math.max(2, pitches.length * .18) ?
      voiced[Math.floor(voiced.length / 2)] : 0;
    if (!hz) pitches.fill(0);
    return { duration: length / rate, attack, ...features, hz, pitches, envelope };
  }

  window.HarmonyProfile = { measure };
})();
