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

  function example(index, target) {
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
      (target ? [0, 0.6] : [0, 0.3, 0.9]).forEach(keys);
    }
    return buffer;
  }

  // 每句留六拍，容纳完整的三秒录音与尾音。随后重放被选中的人和第三位的回答。
  function arrange(clips, target) {
    const rate = context.sampleRate;
    const result = context.createBuffer(1, Math.round(rate * 19.2), rate);
    const mix = result.getChannelData(0);
    const order = [0, 1, 2, target, 2];
    order.forEach((index, slot) => {
      const src = clips[index].getChannelData(0);
      const at = Math.round(slot * 3.6 * rate);
      let peak = 0.001;
      for (const value of src) peak = Math.max(peak, Math.abs(value));
      const level = Math.min(3, 0.76 / peak);
      for (let i = 0; i < src.length; i++) {
        mix[at + i] += src[i] * level * Math.min(1, i / 80, (src.length - i) / 240);
      }
    });
    // 轻鼓和低音只衬托节拍，不将示例中的人物声音混入真人录音。
    for (let beat = 0; beat < 32; beat++) {
      const start = Math.round(beat * 0.6 * rate);
      const root = [130.81, 110, 98, 130.81][Math.floor(beat / 4) % 4];
      for (let i = 0; i < rate * .56; i++) {
        const t = i / rate;
        const kick = .17 * Math.exp(-17 * t) * wave(59 * t + 1 - Math.exp(-62 * t));
        const pluck = .07 * Math.exp(-6 * t) * (wave(root * t) + .5 * wave(1.5 * root * t));
        const tick = .045 * Math.exp(-49 * t) * (wave(1090 * t) + wave(1672 * t));
        mix[start + i] += (beat % 2 ? tick : kick + pluck) * Math.min(1, t * 800, (.56 - t) * 50);
      }
    }
    for (let i = 0; i < mix.length; i++) mix[i] = Math.tanh(mix[i]);
    return result;
  }

  function time() {
    return current ? Math.min(current.source.buffer.duration, context.currentTime - current.start) : position;
  }

  // 用正在播放的示例生成等时宽的峰值，静音处留白。
  function peaks(count) {
    const samples = current?.source.buffer.getChannelData(0);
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
        position = duration(kind);
        current = null;
      }
    };
    const now = context.currentTime;
    level.gain.setValueAtTime(0, now);
    level.gain.setTargetAtTime(1, now, 0.001);
    source.start(now, position);
    current = { source, level, start: now - position };
  }

  window.HarmonySound = { ready, example, arrange, play, stop, time, peaks };
})();
