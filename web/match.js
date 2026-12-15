// 单击的同类音源检索和重演。输入只有数字特征、谱面与乐器库，不需要玩家波形。
(() => {
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const keyHz = midi => 440 * 2 ** ((midi - 69) / 12);
  const keyed = voice => voice === 'piano' || voice === 'marimba';

  function read(a, t) {
    const x = clamp(t, 0, 1) * (a.length - 1);
    const i = Math.floor(x);
    return a[i] + ((a[i + 1] ?? a[i]) - a[i]) * (x - i);
  }

  // 鼓键是打击乐编号。仅对钢琴和马林巴使用琴键频率，底鼓跟随实测共振。
  function target(note) {
    const { voice, profile: p, midi, original } = note;
    if (keyed(voice)) {
      if (!original || !p.hz) return keyHz(midi);
      return p.hz * 2 ** ((midi - original) / 12);
    }
    return voice === 'kick' && p.hz >= 37 && p.hz <= 360 ? p.hz : 0;
  }

  function distance(note, source) {
    const a = note.profile, b = source.profile, hz = target(note);
    const base = keyed(note.voice) ? keyHz(source.midi) : b.hz;
    const ratio = (x, y) => Math.abs(Math.log2(x / y));
    const pitch = !hz ? 0 : base ? ratio(hz, base) : 2;
    // 用相对时间比较轻重和滑音方向，让快慢不同的同类音也可匹配。
    let shape = 0, glide = 0;
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      shape += Math.abs(read(a.envelope, t) - read(b.envelope, t));
      if (!hz || !a.hz || !b.hz) continue;
      const x = read(a.pitches, t), y = read(b.pitches, t);
      if (x && y) glide += Math.min(.5, ratio(x / a.hz, y / b.hz));
    }
    const spectral = 2.4 * Math.abs(a.brightness - b.brightness) +
      .5 * Math.abs(a.bass - b.bass) + .4 * Math.abs(a.tonality - b.tonality);
    return pitch * (keyed(note.voice) ? 3 : 1.45) + spectral +
      .34 * ratio(.035 + a.duration, .035 + b.duration) +
      .1 * ratio(.015 + a.attack, .015 + b.attack) + (shape + .45 * glide) / 11;
  }

  function options(note, list) {
    return list.map((source, id) => ({ id, distance: distance(note, source) }))
      .sort((a, b) => a.distance - b.distance)
      .map(({ id }) => {
        const { hz, duration, brightness } = list[id].profile;
        return { id, hz, duration, brightness };
      });
  }

  // 仅延展乐器的共鸣段，两个读头交叉淡化。接缝附近按整周期取长，避免重放起音。
  function sustain(source, base) {
    const { profile: p, rate, samples } = source;
    const end = Math.min(samples.length - 2, rate * p.duration * .8);
    const period = base ? rate / base : rate * .01;
    const fade = Math.min(end * .2, Math.max(rate * .018, period));
    const begin = Math.min(end * .5, rate * Math.max(.036, p.attack + .015));
    const span = Math.floor((end - begin - fade) / period) * period;
    return { end, fade, span };
  }

  // 规避起音噪声和倍频跳变。缺乏可靠周期的帧沿用该音的中心音高。
  function contour(p) {
    return p.pitches.map((hz, i, curve) => {
      const valid = f => f && f > p.hz * .42 && f < p.hz * 2.4 ? f : p.hz;
      const center = valid(hz);
      return (valid(curve[i - 1] ?? hz) + 2 * center + valid(curve[i + 1] ?? hz)) / 4;
    });
  }

  // 底鼓的衰减段常被其它共振峰盖过。叠合鼓体最响处的相邻周期，得到相位连续的
  // 实录波表，以这一击的音高曲线驱动它。原本的槌头和鼓皮杂响仍从实录直接读取。
  function resonance(source, sample) {
    const { profile: p, rate } = source;
    const period = rate / p.hz;
    const first = Math.floor(Math.max(.02, p.attack) * p.hz);
    if ((first + 3) * period >= source.samples.length - 1) return null;
    const cycle = new Float32Array(257);
    let total = 0;
    for (let j = 0; j < cycle.length; j++) {
      const phase = j / 256;
      for (let k = 0; k < 3; k++) {
        const w = 1 - Math.cos(2 * Math.PI * (phase + k) / 3);
        cycle[j] += sample(period * (first + phase + k)) * w / 3;
      }
      if (j < 256) total += cycle[j];
    }
    const centered = cycle.map(x => x - total / 256);
    const peak = Math.max(Math.max(...centered), -Math.min(...centered));
    return peak > .035 ? centered.map(x => .72 * x / peak) : null;
  }

  function play(dst, rate, start, note, list, gain) {
    const { voice, profile: p, choice } = note;
    const source = list[choice] || list[options(note, list)[0].id];
    const { samples, profile: q } = source;
    const hz = target(note);
    const base = keyed(voice) ? keyHz(source.midi) : q.hz;
    const follow = hz && base;
    const bends = follow && p.hz ? contour(p) : null;
    const drum = voice === 'kick' && follow;
    const { end, fade, span } = sustain(source, follow ? base : 0);
    const duration = Math.max(.045, note.length ?? p.duration);
    const count = Math.min(dst.length - start, Math.round(rate * duration));
    if (count < 2) return;
    const out = new Float32Array(count);
    const release = Math.min(count / 4, rate * (keyed(voice) ? .035 : .012));
    const color = clamp((p.brightness - q.brightness) * 1.6, -.65, .6);
    const filter = 1 - Math.exp(-2 * Math.PI * (drum ? 240 : 2000) / rate);
    const sample = pos => {
      const i = Math.floor(pos);
      return samples[i] + (samples[i + 1] - samples[i]) * (pos - i);
    };
    const cycle = drum ? resonance(source, sample) : null;
    // 两个读头各自按所在位置补偿衰减，交接时音量不会随着读头跳回而突变。
    const normalized = pos => {
      const u = pos / (source.rate * q.duration);
      return sample(pos) / Math.max(.1, read(q.envelope, u)) ** .78;
    };
    let pos = 0, low = 0, peak = 0, phase = 0;
    for (let i = 0; i < count; i++) {
      if (span > 0 && pos >= end) pos -= span;
      if (pos >= samples.length - 1) break;
      const t = i / (count - 1);
      const bend = bends ? read(bends, t) / p.hz : 1;
      const speed = follow ? clamp(hz * bend / base, .22, 5) : 1;
      let x = normalized(pos);
      if (span > 0 && pos > end - fade) {
        const blend = (pos - end + fade) / fade;
        x += (normalized(pos - span) - x) * blend;
      }
      low += filter * (x - low);
      // 保留实录瞬态，同时抵消源乐器自身的衰减，让每击的包络和持续时间独立于移调。
      const volume = read(p.envelope, t);
      const edge = Math.min(1, i / (.0008 * rate), (count - i - 1) / release);
      let value = (x + color * (x - low)) * volume;
      if (cycle) {
        const wet = clamp((i / rate - .014) / .044, 0, .8);
        value += (read(cycle, phase) * volume - value) * wet;
        phase = (phase + hz * bend / rate) % 1;
      }
      out[i] = value * edge;
      peak = Math.max(peak, Math.abs(out[i]));
      pos += source.rate / rate * speed;
    }
    const scale = gain * .86 / Math.max(.08, peak);
    for (let i = 0; i < count; i++) dst[start + i] += scale * out[i];
  }

  window.HarmonyMatch = { options, play };
})();
