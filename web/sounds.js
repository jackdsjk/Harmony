// 共享一个本机音频时钟。录音、润色版和混音由本轮持有，播放器不缓存。
(() => {
  const wave = cycles => Math.sin(2 * Math.PI * cycles);
  let context, output, current;
  let position = 0, generation = 0;

  async function ready() {
    if (!context) {
      context = new (window.AudioContext || window.webkitAudioContext)();
      output = context.createGain();
      output.connect(context.destination);
    }
    if (context.state !== 'running') await context.resume();
    return context;
  }

  function example(index) {
    const rate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.round(rate * 2.4), rate);
    const track = buffer.getChannelData(0);

    function note(at, length, sample) {
      const start = Math.round(at * rate);
      const count = Math.min(Math.round(length * rate), track.length - start);
      for (let i = 0; i < count; i++) {
        const fade = Math.min(1, i / 30, (count - i) / 240);
        track[start + i] += fade * sample(i / rate);
      }
    }

    function hum(at, pitch, length) {
      note(at, length, t => {
        const phase = pitch * t - 0.35 * (1 - Math.exp(-45 * t)) + 0.047 * wave(5 * t);
        const tone = wave(phase) + 0.42 * wave(2 * phase) + 0.18 * wave(3 * phase);
        return 0.36 * tone * Math.sin(Math.PI * (t / length) ** 0.75);
      });
    }

    function cup(at) {
      note(at, 0.58, t => 0.38 * Math.exp(-8 * t) * wave(784 * t)
        + 0.16 * Math.exp(-15 * t) * wave(2087 * t)
        + 0.16 * Math.exp(-95 * t) * wave(3720 * t));
    }

    function keys(at) {
      [2637, 3520, 2093, 3951].forEach((pitch, i) => {
        note(at + i * 0.037, 0.28, t => 0.24 * Math.exp(-20 * t)
          * (wave(pitch * t) + 0.54 * wave(pitch * 1.83 * t)));
      });
    }

    if (index === 0) {
      hum(0, 329.63, 0.25);
      hum(0.3, 392, 0.39);
      hum(0.9, 440, 0.3);
    } else if (index === 1) {
      [0, 0.6].forEach(cup);
    } else {
      keys(0.12);
    }
    return buffer;
  }

  function time() {
    return current ? Math.min(current.source.buffer.duration, context.currentTime - current.start) : position;
  }

  // 分窗读取峰值。暂停、裁剪与播放时使用同一套波形。
  function peaks(count, buffer = current?.source.buffer) {
    const samples = buffer?.getChannelData(0);
    if (!samples) return [];
    const width = samples.length / count;
    return Array.from({ length: count }, (_, i) => {
      let peak = 0;
      for (let j = Math.floor(i * width); j < Math.floor((i + 1) * width); j++) {
        peak = Math.max(peak, Math.abs(samples[j]));
      }
      return peak;
    });
  }

  function stop() {
    generation++;
    if (!current) return;
    position = time();
    const now = context.currentTime;
    current.level.gain.setTargetAtTime(0, now, 0.002);
    current.source.stop(now + 0.012);
    current = null;
  }

  async function play(buffer, offset = 0) {
    stop();
    const request = generation;
    await ready();
    if (request !== generation) return;
    position = offset >= buffer.duration ? 0 : Math.max(0, offset);
    const source = context.createBufferSource();
    source.buffer = buffer;
    const level = context.createGain();
    source.connect(level).connect(output);
    source.onended = () => {
      source.disconnect();
      level.disconnect();
      if (current?.source === source) {
        position = buffer.duration;
        current = null;
      }
    };
    const now = context.currentTime;
    level.gain.setValueAtTime(0, now);
    level.gain.setTargetAtTime(1, now, 0.001);
    source.start(now, position);
    current = { source, level, start: now - position };
  }

  // 只衰减均方根电平较高的一段，保留原始混音与动态范围。
  function balance(a, b) {
    const tracks = [a, b];
    const rms = tracks.map(buffer => {
      const data = buffer.getChannelData(0);
      let sum = 0;
      for (const x of data) sum += x * x;
      return Math.sqrt(sum / data.length);
    });
    const target = Math.min(...rms);
    return tracks.map((buffer, i) => {
      if (!target || rms[i] === target) return buffer;
      const copy = context.createBuffer(1, buffer.length, buffer.sampleRate);
      const src = buffer.getChannelData(0);
      const dst = copy.getChannelData(0);
      for (let j = 0; j < src.length; j++) dst[j] = src[j] * (target / rms[i]);
      return copy;
    });
  }

  window.HarmonySound = { ready, example, play, stop, time, peaks, balance };
})();
