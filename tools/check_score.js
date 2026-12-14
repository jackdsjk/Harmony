// rtk node tools/check_score.js。纯内存合成输入，不打开麦克风或扬声器。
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
require('../web/timbre.js');
require('../web/score.js');

function tone(starts, pitch, decay = 9, sampleRate = 24000, noise = 0) {
  const raw = new AudioBuffer({ sampleRate, length: 3 * sampleRate });
  const src = raw.samples;
  for (let i = 0; i < src.length; i++) src[i] = noise * Math.sin(67 * i);
  for (const start of starts) {
    for (let i = 0; i < sampleRate * .55; i++) {
      const t = i / sampleRate;
      src[Math.round(sampleRate * start) + i] += .4 * Math.sin(2 * Math.PI * pitch * t) * Math.exp(-decay * t);
    }
  }
  return raw;
}

const { analyze, render, local, preview } = HarmonyScore;
const blank = tone([], 0);
assert.throws(() => analyze(blank), { name: 'SilentInput' });
blank.samples.fill(1);
assert.throws(() => analyze(blank), { name: 'TooLoud' });
blank.samples.fill(0);
blank.samples[2000] = .005;
assert.equal(analyze(blank).length, 1);
for (const rate of [16000, 44100, 48000]) {
  const click = new AudioBuffer({ sampleRate: rate, length: rate * .01 });
  click.samples[click.length - 1] = .01;
  const hits = analyze(click);
  assert.equal(hits.length, 1);
  assert.ok(hits[0].ms >= 0 && hits[0].ms < 10);
  assert.equal(hits[0].level, 100);
  assert.equal(hits[0].midi, 0);
  const one = analyze(tone([.31], 438, 8, rate, .01));
  assert.equal(one.length, 1);
  assert.ok(Math.abs(one[0].ms - 310) <= 20);
  assert.equal(one[0].midi, 69);
}

const take = (raw, style) => ({ raw, style, hits: analyze(raw) });
const takes = [
  take(tone([0, .6, 1.2], 330, 4), 'polish'),
  take(tone([.1, .7], 784), 'instrument'),
  take(tone([.2], 220), 'instrument')
];
assert.deepEqual(takes.map(t => t.hits.length), [3, 2, 1]);
const score = {
  groove: 'straight',
  chords: Array.from({ length: 8 }, () => ({ root: 48, mood: 'major' })),
  parts: takes.map(t => ({
    brightness: 55, decay: 40,
    notes: t.hits.map((_, i) => ({ step: i * 4, source: i, midi: 67 + i, velocity: 90 }))
  }))
};

const first = render(takes, 0, score);
const second = render(takes, 1, score);
const segment = (audio, time) => audio.samples.subarray(
  Math.round(time * audio.sampleRate), Math.round((time + .1) * audio.sampleRate));
const audible = (audio, time) => segment(audio, time).some(x => Math.abs(x) > .05);
for (const audio of [first.mix, ...first.stems]) {
  assert.equal(audio.duration, 19.2);
  assert.ok(audio.samples.every(x => Math.abs(x) < 1));
}
first.stems.forEach((stem, i) => {
  const order = [[0, 0], [2.4, 1], [4.8, 2], [7.2, 0], [8.4, 1], [9.6, 0], [12, 2], [14.4, 3], [18.6, 3]];
  order.forEach(([time, part]) => assert.equal(audible(stem, time), part === i || part === 3));
  const muted = first.mixWithout(i);
  assert.notDeepEqual(segment(muted, i * 2.4), segment(first.mix, i * 2.4));
  assert.ok(audible(muted, i * 2.4)); // 伴奏保留
  const otherTime = ((i + 1) % 3) * 2.4;
  assert.deepEqual(segment(muted, otherTime), segment(first.mix, otherTime));
  assert.deepEqual(muted.samples, first.mixWithout(i).samples);
});
assert.ok(first.mix.samples.subarray(16.8 * 24000, 18.6 * 24000).every(x => !x));
assert.ok(audible(first.stems[0], 7.2 + .6));
assert.ok(audible(first.stems[1], 8.4 + .6));
assert.ok(audible(first.stems[2], 12 + 1.2));
assert.ok(!audible(second.stems[2], 12 + 1.2));
assert.deepEqual(segment(first.stems[2], 4.8), segment(second.stems[2], 4.8));
const offline = takes.map(({ raw, style }) => ({ raw, style }));
const sample = local(offline, 1);
assert.equal(sample.mix.duration, 19.2);
assert.ok(audible(sample.stems[1], 9.6));
assert.ok(!audible(sample.stems[0], 9.6));
assert.notDeepEqual(segment(sample.mixWithout(2), 12), segment(sample.mix, 12));
const one = preview([offline[0]], 0, 0);
const two = preview([offline[0], offline[1]], 0, 1);
const three = preview([null, offline[1], offline[2]], 1, 2);
for (const audio of [one, two, three]) {
  assert.equal(audio.duration, 4.8);
  assert.ok(audible(audio, 0) && audible(audio, 2.4));
}
assert.deepEqual(segment(one, 0), segment(one, 2.4));
assert.deepEqual(segment(one, 0), segment(two, 0));
assert.notDeepEqual(segment(one, 2.4), segment(two, 2.4));
assert.notDeepEqual(segment(three, 3.6), segment(preview(offline, 0, 2), 3.6));
const other = render([takes[0], take(tone([.1, .7], 510, 18), 'instrument'), takes[2]], 0, score);
assert.notDeepEqual(segment(first.stems[1], 2.4), segment(other.stems[1], 2.4));
assert.deepEqual(segment(first.stems[0], 0), segment(other.stems[0], 0));
const switched = render([{ ...takes[0], style: 'instrument' }, ...takes.slice(1)], 0, score);
assert.notDeepEqual(segment(first.stems[0], 0), segment(switched.stems[0], 0));
score.parts[0].notes[0].midi = 60;
score.chords[1].mood = 'minor';
const changed = render(takes, 0, score);
assert.notDeepEqual(segment(first.stems[0], 0), segment(changed.stems[0], 0));
assert.notDeepEqual(segment(first.mix, 2.4), segment(changed.mix, 2.4));
assert.deepEqual(segment(first.stems[1], 2.4), segment(changed.stems[1], 2.4));

// 只替换语音首音或尾音，检查其影响只出现在原来的位置。重复 source 也不重播字词。
const speechScore = structuredClone(score);
speechScore.parts[2] = { ...speechScore.parts[0], kind: 'speech',
  notes: speechScore.parts[0].notes.map(n => ({ ...n, source: 0 })) };
const speak = (a, b) => {
  const raw = tone([.1], a);
  const end = tone([2.4], b);
  for (let i = 0; i < raw.length; i++) raw.samples[i] += end.samples[i];
  return render([takes[0], takes[1], take(raw, 'polish')], 0, speechScore).stems[2];
};
const voice = speak(300, 530), startChange = speak(370, 530), endChange = speak(300, 630);
for (const start of [4.8, 12, 14.4]) {
  const delta = (sound, time) => {
    const a = segment(voice, start + time), b = segment(sound, start + time);
    return a.reduce((peak, x, i) => Math.max(peak, Math.abs(x - b[i])), 0);
  };
  assert.ok(delta(startChange, 0) > .1);
  assert.ok(delta(startChange, 1.2) < .001);
  assert.ok(delta(endChange, 2) > .1);
}
assert.deepEqual(segment(voice, 18.6), segment(endChange, 18.6));
assert.ok(audible(voice, 18.6));
// 单击有延伸，两次敲击保留原重音数量。合奏中的个人声部不含伴奏。
const peak = (stem, time) => segment(stem, time).reduce((p, x) => Math.max(p, Math.abs(x)), 0);
assert.ok(peak(sample.stems[2], 4.8 + 1.2) > 2 * peak(sample.stems[2], 4.8 + 1.1));
assert.ok(peak(sample.stems[1], 2.4 + 1.2) < peak(sample.stems[1], 2.4 + 1.1));
console.log('音头检测、换录音、风格、选人、乐谱、和声、声部时序、单轨静音、本机合奏与预览、语音首尾检查通过');
