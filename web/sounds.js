// v0.1 的固定合成示例。每次试听只启动一个声源，时间与进度条共用音频时钟。
(() => {
  const lengths = { voice: 2.4, cup: 2.4, keys: 2.4, reply: 4.8, song: 19.2 };
  const duration = kind => lengths[kind] ?? 0;
  const accents = [[0, 0.3, 0.9], [0, 0.6]];
  const cache = new Map();
  let context, output, current;
  let position = 0, generation = 0;

  function render(kind, target) {
    const rate = 24000;
    const buffer = context.createBuffer(1, Math.round(rate * duration(kind)), rate);
    const track = buffer.getChannelData(0);
    const wave = cycles => Math.sin(2 * Math.PI * cycles);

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

    const voice = at => {
      hum(at, 329.63, 0.25);
      hum(at + 0.3, 392, 0.39);
      hum(at + 0.9, 440, 0.3);
    };
    const cups = at => accents[1].forEach(t => cup(at + t));
    const jingle = at => [0, 0.45, 0.75, 1.5].forEach(t => keys(at + t));
    const question = target ? cups : voice;
    const answer = at => accents[target].forEach(t => keys(at + t));

    if (kind === "voice") voice(0);
    if (kind === "cup") cups(0);
    if (kind === "keys") jingle(0);
    if (kind === "reply") {
      question(0);
      answer(2.4);
    }
    if (kind === "song") {
      voice(0);
      cups(2.4);
      jingle(4.8);
      voice(7.2);
      accents[0].forEach(t => cup(8.4 + t));
      question(9.6);
      answer(12);

      // 最后两小节才进入伴奏。收尾前空一拍，三声一起落在第八小节末拍。
      question(14.4);
      answer(15.6);
      cups(16.8);
      [14.4, 15.6, 16.8, 18.6].forEach((at, i) => {
        const root = [220, 174.61, 196, 261.63][i];
        note(at, 1.1, t => 0.095 * Math.exp(-3 * t)
          * (wave(root * t) + wave(root * 1.5 * t) + wave(root * 0.5 * t)));
        note(at, 0.26, t => 0.22 * Math.exp(-14 * t) * wave(65 * t + 1 - Math.exp(-75 * t)));
      });
      hum(18.6, 523.25, 0.53);
      cup(18.6);
      keys(18.6);
    }
    for (let i = 0; i < track.length; i++) track[i] = 0.9 * Math.tanh(track[i]);
    return buffer;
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

  async function play(kind, target = 0, offset = 0) {
    if (!Object.hasOwn(lengths, kind) || ![0, 1].includes(target) || !Number.isFinite(offset)) {
      throw new RangeError("无效的示例或播放位置");
    }
    stop();
    const request = generation;
    if (!context) {
      context = new (window.AudioContext || window.webkitAudioContext)();
      output = context.createGain();
      output.connect(context.destination);
    }
    if (context.state !== "running") await context.resume();
    if (request !== generation) return;

    position = Math.max(0, Math.min(offset, duration(kind)));
    if (position === duration(kind)) return;
    const key = kind === "reply" || kind === "song" ? kind + target : kind;
    if (!cache.has(key)) cache.set(key, render(kind, target));
    const source = context.createBufferSource();
    source.buffer = cache.get(key);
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

  window.HarmonySound = { play, stop, time, duration, peaks };
})();
