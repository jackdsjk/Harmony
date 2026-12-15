// 只演奏谱面给出的和弦与律动。各小节独立合成，不跨入留白，也不改动已有声部。
(() => {
  const tau = 2 * Math.PI;
  const hz = midi => 440 * 2 ** ((midi - 69) / 12);
  const thirds = { major: 4, minor: 3, sus2: 2, sus4: 5 };

  // 将三个和弦音排在中音区。试用相邻转位，选择离上一和弦最近的一组。
  function voicing({ root, mood }, previous) {
    const notes = [0, thirds[mood], 7].map(n => 55 + (root + n - 7) % 12).sort((a, b) => a - b);
    if (!previous) return notes;
    const from = voicing(previous);
    const distance = chord => chord.reduce((sum, n, i) => sum + (n - from[i]) ** 2, 0);
    const [a, b, c] = notes;
    return [[c - 12, a, b], [b, c, a + 12]].reduce((best, next) =>
      distance(next) < distance(best) ? next : best, notes);
  }

  function accompany(dst, rate, start, chord, groove, duration = 2.4, index = 0, previousChord = null, strike = null) {
    const base = Math.round(start * rate);
    const end = Math.min(dst.length, Math.round((start + duration) * rate));
    const swing = groove === 'swing', pulse = groove === 'pulse';
    const at = step => base + Math.round(rate * (.15 * step + (swing && step % 2 ? .04 : 0)));
    const final = index === 7;
    // 问答与三人齐奏时收轻伴奏，给原声留出空间。
    const level = index === 3 || index === 6 ? .74 : 1;

    // 电琴和拨弦低音。用旋转递推生成基音，二、三次谐波比基音消退得快。
    function note(offset, midi, seconds, gain, bass = false) {
      const count = Math.min(end - offset, Math.round(seconds * rate));
      if (strike) return strike(dst, rate, offset, 'piano', midi, count, gain * level * 1.55);
      const angle = tau * hz(midi) / rate;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const decay = Math.exp(-(bass ? 2.6 : 1.65) / rate);
      const attack = rate * (bass ? .006 : .013);
      const release = rate * (final ? .11 : .06);
      let x = 1, y = 0, env = 1;
      for (let i = 0; i < count; i++) {
        const overtone = .48 * x + .12 * (3 - 4 * y * y);
        const fade = Math.min(1, i / attack, (count - i - 1) / release);
        dst[offset + i] += gain * level * fade * env * y * (1 + env * env * overtone);
        const next = x * cos - y * sin;
        y = y * cos + x * sin;
        x = next;
        env *= decay;
      }
    }

    // 底鼓从 135 Hz 连续滑向 50 Hz。短促的边鼓用两个非整数比的共振峰。
    function hit(step, gain, rim = false) {
      const offset = at(step);
      if (strike) return strike(dst, rate, offset, rim ? 'snare' : 'kick', 0,
        Math.min(end - offset, Math.round(rate * (rim ? .2 : .48))), gain * level * 1.35);
      const count = Math.min(end - offset, Math.round((rim ? .085 : .23) * rate));
      for (let i = 0; i < count; i++) {
        const t = i / rate;
        const sound = rim ? Math.sin(tau * 965 * t) + .6 * Math.sin(tau * 1532 * t)
          : Math.sin(tau * (50 * t + 1.7 * (1 - Math.exp(-50 * t))));
        const fade = Math.min(1, t * 600, (count - i - 1) / (.008 * rate));
        dst[offset + i] += gain * level * fade * sound * Math.exp(-(rim ? 64 : 24) * t);
      }
    }

    const keys = voicing(chord, previousChord);
    keys.forEach((midi, i) => note(at(0) + Math.round(rate * (.008 + i * .014)),
      midi, pulse ? .49 : 1.65, .033 - i * .003));
    note(at(0), chord.root, pulse ? .48 : 1.1, .079, true);
    hit(0, .085);
    if (final) return;

    // 直拍让后半小节的分解和弦接上低音，摇摆时将弱位推后，脉冲逐拍收放。
    if (pulse) {
      for (const step of [4, 8, 12]) {
        hit(step, step === 8 ? .069 : .047);
        note(at(step), chord.root, .47, .055, true);
        note(at(step + 2), keys[step === 8 ? 2 : 1], .26, .034);
      }
    } else {
      hit(8, .059);
      note(at(8), chord.root + (chord.root < 41 ? 7 : -5), .95, .061, true);
      note(at(swing ? 7 : 8), keys[1], .88, .037);
      note(at(swing ? 11 : 10), keys[2], .9, .031);
    }
    if (index > 0 && index !== 3) {
      hit(4, .021, true);
      hit(12, .026, true);
      if (swing) hit(15, .012, true);
    }
  }

  window.HarmonyBacking = { accompany };
})();
