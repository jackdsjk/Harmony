// rtk proxy node tools/check_backing.js。只检查内存中的伴奏，不录音或写文件。
const assert = require('node:assert/strict');
global.window = global;
require('../web/backing.js');
const { accompany } = HarmonyBacking;
const chord = { root: 48, mood: 'major' };
const peak = data => data.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
const rms = data => Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length);

for (const rate of [16000, 44100, 48000]) {
  const frame = t => Math.round(rate * t);
  const preview = new Float32Array(frame(4.8));
  for (const t of [0, 2.4]) accompany(preview, rate, t, chord, 'straight');
  assert.deepEqual(preview.subarray(0, frame(2.4)), preview.subarray(frame(2.4)));
  const outputs = ['straight', 'swing', 'pulse'].map(groove => {
    const data = new Float32Array(frame(19.2));
    const chords = [48, 45, 41, 43, 48, 45, 43, 48].map(root =>
      ({ root, mood: root === 45 ? 'minor' : 'major' }));
    chords.forEach((current, i) => {
      const start = i === 7 ? 18.6 : 2.4 * i;
      accompany(data, rate, start, current, groove, i === 7 ? .6 : 2.4, i, chords[i - 1]);
      assert.ok(peak(data.subarray(frame(start), frame(start + .1))) > .05);
    });
    assert.ok(peak(data) < .3 && rms(data) > .01);
    assert.ok(data.subarray(frame(16.8), frame(18.6)).every(x => x === 0));
    assert.equal(data.at(-1), 0);
    return (from, to) => rms(data.subarray(frame(from), frame(to)));
  });
  const [straight, swing, pulse] = outputs;
  assert.ok(pulse(.6, .68) > 1.5 * straight(.6, .68));
  assert.equal(swing(1.05, 1.09), straight(1.05, 1.09));
  assert.ok(swing(1.1, 1.19) > 2 * straight(1.1, 1.19));
}

// 从实际波形测量和弦音，检查大、小、挂留和弦以及相邻转位的选择。
function level(midi, mood, previous) {
  const rate = 24000, data = new Float32Array(rate * 2.4);
  accompany(data, rate, 0, { ...chord, mood }, 'straight', 2.4, 0, previous);
  const step = 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / rate;
  const segment = data.subarray(rate * .13, rate * .55);
  let x = 0, y = 0;
  segment.forEach((v, i) => {
    x += Math.cos(i * step) * v;
    y += Math.sin(i * step) * v;
  });
  return 2 * Math.hypot(x, y) / segment.length;
}

for (const [mood, note] of [['major', 64], ['minor', 63], ['sus2', 62], ['sus4', 65]]) {
  assert.ok(level(note, mood) > .01);
  assert.ok(level(note === 64 ? 63 : 64, mood) < .005);
}
const previous = { root: 51, mood: 'minor' };
assert.ok(level(55, 'major') > level(67, 'major'));
assert.ok(level(55, 'major', previous) < level(67, 'major', previous));
console.log('伴奏时序、留白、强弱拍、摇摆落点、和弦与转位检查通过');
