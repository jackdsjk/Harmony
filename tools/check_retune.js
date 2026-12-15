// 仅用内存信号验证轻修音，不打开设备或留存样本。
const assert = require('node:assert/strict');
global.window = global;
global.AudioBuffer = class {
  constructor({ sampleRate, length }) {
    this.sampleRate = sampleRate;
    this.length = length;
    this.duration = length / sampleRate;
    this.samples = new Float32Array(length);
  }
  getChannelData(channel) {
    assert.equal(channel, 0);
    return this.samples;
  }
};
require('../web/pitchy.js');
require('../web/denoise.js');
require('../web/timbre.js');
require('../web/backing.js');
require('../web/score.js');
require('../web/retune.js');

const wave = cycles => Math.sin(2 * Math.PI * cycles);
function hum(rate, hz, cents) {
  const input = new AudioBuffer({ sampleRate: rate, length: Math.round(1.2 * rate) });
  let phase = 0;
  for (let i = 0; i < rate; i++) {
    const t = i / rate;
    phase += hz * 2 ** ((cents + 12 * wave(5 * t)) / 1200) / rate;
    const tone = wave(phase) + .22 * wave(2 * phase) + .08 * wave(3 * phase);
    input.samples[Math.round(.1 * rate) + i] = .34 * tone * Math.min(1, t / .08, (1 - t) / .1);
  }
  return input;
}

// 由正向过零间隔估频，独立于 Pitchy 算法和音头里的 MIDI 值。
function deviation(buffer, hz, from, to) {
  const rate = buffer.sampleRate, src = buffer.samples;
  const crossings = [];
  for (let i = Math.round(rate * from); i < rate * to; i++) {
    if (src[i] <= 0 && src[i + 1] > 0) crossings.push(i - src[i] / (src[i + 1] - src[i]));
  }
  assert.ok(crossings.length >= 4);
  const actual = rate * (crossings.length - 1) / (crossings.at(-1) - crossings[0]);
  return 1200 * Math.log2(actual / hz);
}

function corrected(input) {
  const before = input.samples.slice();
  const result = HarmonyRetune.correct(input, HarmonyScore.analyze(input));
  assert.notEqual(result, input);
  assert.deepEqual(input.samples, before);
  assert.equal(result.length, input.length);
  assert.equal(result.sampleRate, input.sampleRate);
  assert.ok(result.samples.every(x => Number.isFinite(x) && Math.abs(x) <= 1));
  return result;
}

for (const rate of [16000, 44100, 48000]) {
  for (const [hz, cents] of [[110, -32], [220, 24], [440, -32]]) {
    const input = hum(rate, hz, cents);
    const output = corrected(input);
    const error = deviation(output, hz, .2, 1);
    assert.ok(Math.abs(error - .35 * cents) < 2);
    const vibrato = b => deviation(b, hz, .32, .38) - deviation(b, hz, .22, .28);
    assert.ok(Math.abs(vibrato(output) - vibrato(input)) < 2);
    assert.deepEqual(output.samples.slice(0, .13 * rate), input.samples.slice(0, .13 * rate));
    assert.deepEqual(output.samples.slice(1.1 * rate), input.samples.slice(1.1 * rate));
    const energy = b => b.samples.reduce((sum, x) => sum + x * x, 0);
    assert.ok(Math.abs(energy(output) / energy(input) - 1) < .03);
  }

  // 正确音准、带偏差的杯声、短浊音和气声均应逐采样保留。
  const onPitch = hum(rate, 220, 0);
  const cup = new AudioBuffer({ sampleRate: rate, length: rate });
  const speech = new AudioBuffer({ sampleRate: rate, length: rate });
  let seed = 73;
  for (let i = 0; i < rate; i++) {
    const t = i / rate;
    cup.samples[i] = .4 * wave(448 * t) * Math.exp(-8 * t) + .12 * wave(1207 * t) * Math.exp(-18 * t);
    seed = seed * 16807 % 2147483647;
    speech.samples[i] = t < .1 ? .25 * wave(225 * t) : .09 * (seed / 2147483647 - .5);
  }
  for (const input of [onPitch, cup, speech]) assert.deepEqual(corrected(input).samples, input.samples);
}

// 带底噪的两句一高一低。按网页顺序先清理，再分音、修音、润色，不能把两句往同一方向移。
const rate = 44100;
const pair = new AudioBuffer({ sampleRate: rate, length: Math.round(2.4 * rate) });
const first = hum(rate, 220, 24);
pair.samples.set(first.samples);
pair.samples.set(hum(rate, 440, -32).samples, first.length);
for (let i = 0; i < pair.length; i++) pair.samples[i] += .018 * wave(50 * i / rate);
const polished = HarmonyTimbre.polish(corrected(HarmonyDenoise.clean(pair)));
assert.ok(Math.abs(deviation(polished, 220, .2, 1) - 8) < 2);
assert.ok(Math.abs(deviation(polished, 440, 1.4, 2.2) + 11) < 2);
console.log('哼唱轻修音、颤音保留、音量与时长、原声不变、杯声及语音瞬态保护通过');
