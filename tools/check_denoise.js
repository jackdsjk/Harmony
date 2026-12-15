// 仅在内存中合成已知波形，独立测量降噪后的误差与保留的原信号强度。
const assert = require('node:assert/strict');
global.window = global;
global.AudioBuffer = class {
  constructor({ sampleRate, length, numberOfChannels }) {
    assert.equal(numberOfChannels, 1);
    this.sampleRate = sampleRate;
    this.length = length;
    this.samples = new Float32Array(length);
  }
  getChannelData(channel) {
    assert.equal(channel, 0);
    return this.samples;
  }
};
require('../web/pitchy.js');
require('../web/denoise.js');

const sine = x => Math.sin(2 * Math.PI * x);
const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const energy = a => dot(a, a);
for (const rate of [16000, 44100, 48000]) {
  const part = (a, from, to) => a.subarray(Math.round(from * rate), Math.round(to * rate));
  function clean(samples) {
    const raw = new AudioBuffer({ sampleRate: rate, length: samples.length, numberOfChannels: 1 });
    raw.samples.set(samples);
    const result = HarmonyDenoise.clean(raw);
    assert.notEqual(result.samples, raw.samples);
    assert.deepEqual(raw.samples, samples);
    assert.equal(result.sampleRate, rate);
    assert.equal(result.length, samples.length);
    assert.ok(result.samples.every(x => Number.isFinite(x) && Math.abs(x) <= 1));
    return result.samples;
  }

  // 第一帧就有敲击，后段只含底噪。分别测发声时和停声后的误差。
  const hit = Float32Array.from({ length: 2 * rate }, (_, i) => {
    const t = i / rate;
    return t < .95 ? Math.exp(-5*t) * (.52 * sine(440*t + .25) + .14 * sine(1298*t)) : 0;
  });
  let seed = 73;
  function white() {
    seed = seed * 16807 % 2147483647;
    return .036 * (seed / 2147483647 - .5);
  }
  for (const [noise, limit] of [[white, .55], [t => .02 * sine(50*t), .25],
    [t => .02 * sine(60*t), .25], [t => white() + .02 * sine(50*t), .4]]) {
    const input = hit.map((x, i) => x + noise(i / rate));
    const output = clean(input);
    const residual = a => a.map((x, i) => x - hit[i]);
    const before = residual(input), after = residual(output);
    for (const [from, to] of [[.08, .7], [1.2, 1.8]]) {
      const gain = Math.sqrt(energy(part(after, from, to)) / energy(part(before, from, to)));
      assert.ok(gain < limit, `${rate} Hz，${from} 秒起残差比例 ${gain}`);
    }
    // 对干净波形做投影，避免将残余噪声的能量计作余韵。
    for (const [from, to] of [[0, .005], [.66, .81]]) {
      const ref = part(hit, from, to);
      const gain = dot(part(output, from, to), ref) / energy(ref);
      assert.ok(Math.abs(gain - 1) < .1, `${rate} Hz，${from} 秒起敲击保留比例 ${gain}`);
    }
  }

  // 没有安静窗口时，低音和泛音应保留。静音和短于一窗的点击也不应丢失边界。
  const sustained = Float32Array.from({ length: rate }, (_, i) =>
    .45 * sine(110*i/rate) + .12 * sine(220*i/rate));
  const error = clean(sustained).map((x, i) => x - sustained[i]);
  assert.ok(Math.sqrt(energy(error) / energy(sustained)) < .04);
  assert.equal(energy(clean(new Float32Array(rate))), 0);
  for (const length of [1, 73, rate]) {
    for (const index of [0, length - 1]) {
      const click = new Float32Array(length);
      click[index] = .9;
      assert.ok(clean(click)[index] > .85);
    }
  }
}
console.log('白噪、50/60 Hz 工频声、敲击起音和余韵、连续低音、静音与边界点击检查通过');
