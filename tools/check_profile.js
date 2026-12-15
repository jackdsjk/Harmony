// 只在内存中构造测试信号，检查单次发声的特征提取，不使用设备或外部音源。
const assert = require('node:assert/strict');
global.window = global;
require('../web/pitchy.js');
require('../web/profile.js');

const wave = cycles => Math.sin(2 * Math.PI * cycles);
const near = (value, expected, tolerance) =>
  assert.ok(Math.abs(value - expected) <= tolerance, `${value} 超出 ${expected} ± ${tolerance}`);
const pitchAt = (p, seconds) => p.pitches[Math.round(seconds / p.duration * (p.pitches.length - 1))];

for (const rate of [16000, 44100, 48000]) {
  function measure(sound, duration = .5) {
    const samples = Float32Array.from({ length: Math.round(rate * duration) }, (_, i) => sound(i / rate));
    const before = samples.slice();
    const p = HarmonyProfile.measure(samples, rate);
    assert.deepEqual(samples, before);
    assert.deepEqual(JSON.parse(JSON.stringify(p)), p);
    assert.ok(Object.values(p).flat().every(Number.isFinite));
    assert.ok(p.duration <= samples.length / rate && p.attack >= 0 && p.attack <= p.duration);
    assert.ok([p.brightness, p.bass, p.tonality, ...p.envelope].every(v => v >= 0 && v <= 1));
    assert.equal(p.envelope.length, p.pitches.length);
    assert.ok(p.envelope.length >= 2 && p.envelope.length <= 129);
    assert.equal(Math.max(...p.envelope), p.duration ? 1 : 0);
    return p;
  }

  for (const hz of [40, 50, 440, 2200]) {
    const p = measure(t => .3 * wave(hz * t));
    near(p.hz, hz, .005 * hz);
    assert.ok(p.tonality > .95);
  }
  // 二次谐波比基频响，或只剩相邻的二、三次谐波，仍应找回基频。
  near(measure(t => .16 * wave(180 * t) + .45 * wave(360 * t)).hz, 180, 1);
  near(measure(t => .4 * wave(360 * t) + .35 * wave(540 * t)).hz, 180, 1);

  // 模拟低音鼓的快速下滑，以及相同中心音高附近的连续颤音。
  const drum = measure(t => .6 * wave(48 * t + 100 * (1 - Math.exp(-35 * t)) / 35) * Math.exp(-11 * t));
  near(drum.hz, 48, 2);
  near(drum.duration, .32, .02);
  assert.ok(drum.pitches[0] > 100 && drum.pitches[0] < 150);
  near(pitchAt(drum, .08), 54, 4);
  near(pitchAt(drum, .2), 48, 2);
  assert.ok(drum.bass > .9 && drum.brightness < .15 && drum.envelope.at(-1) < .1);
  const vibrato = measure(t => .4 * wave(330 * t + 8 / (10 * Math.PI) * wave(5 * t)), 3);
  near(vibrato.hz, 330, 1);
  for (const t of [.1, .3, .5]) {
    near(pitchAt(vibrato, t), 322, 2);
    near(pitchAt(vibrato, t + .1), 338, 2);
  }

  const swell = measure(t => .8 * wave(220 * t) * Math.min(1, t / .081) * Math.exp(-3 * t));
  near(swell.attack, .075, .01);
  assert.ok(swell.envelope[0] < .15 && swell.envelope.at(-1) < .4);
  near(measure(t => t < .28 ? .3 * wave(220 * t) : 0).duration, .28, .005);

  let seed = 1;
  const noise = () => (seed = seed * 16807 % 2147483647) / 1073741824 - 1;
  for (const p of [measure(noise), measure(t => noise() * Math.exp(-20 * t))]) {
    assert.ok(p.brightness > .65 && p.bass < .1 && p.tonality < .1);
    assert.equal(p.hz, 0);
    assert.ok(p.pitches.every(v => v === 0));
  }
  for (const d of [0, .5]) assert.equal(measure(() => 0, d).duration, 0);
  const click = measure(t => t === 0 ? .95 : 0);
  assert.equal(click.hz, 0);
  assert.ok(click.brightness > .65 && click.bass < .1);
  near(click.duration, .005, .001);
}
console.log('单音特征通过低频鼓体、滑音、颤音、泛音、明暗、包络、尾部空拍和无调打击检查');
