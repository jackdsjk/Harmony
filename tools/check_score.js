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
require('../web/pitchy.js');
require('../web/timbre.js');
require('../web/backing.js');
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

const { analyze, render, local, preview, audition } = HarmonyScore;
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
  // 只有一次短促而清晰的共振适合复奏。瞬态和持续长音都不能冒充杯响。
  const { ringPitch } = HarmonyTimbre;
  assert.equal(ringPitch(click, hits[0].ms), 0);
  assert.equal(ringPitch(tone([.1], 440, 0, rate), 100), 0);
  assert.ok(Math.abs(ringPitch(tone([.1], 1046.5, 9, rate), 100) - 84) < .15);
  const one = analyze(tone([.31], 438, 8, rate, .01));
  assert.equal(one.length, 1);
  assert.ok(Math.abs(one[0].ms - 310) <= 20);
  assert.equal(one[0].midi, 69);
}

const take = (clean, style) => ({ clean, style, hits: analyze(clean) });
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
const offline = takes.map(({ clean, style }) => ({ clean, style }));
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

// 从输出波形独立估计主频，不依赖被测音高检测器或返回的乐谱。用 Goertzel 扫描半音附近的频率。
function heardNote(audio, time) {
  const samples = segment(audio, time + .02);
  let best, strongest = 0;
  for (let midi = 48; midi <= 100; midi += .25) {
    const hz = 440 * 2 ** ((midi - 69) / 12);
    const coeff = 2 * Math.cos(2 * Math.PI * hz / audio.sampleRate);
    let a = 0, b = 0;
    for (const x of samples) {
      const value = x + coeff * a - b;
      b = a;
      a = value;
    }
    const energy = a * a + b * b - coeff * a * b;
    if (energy > strongest) {
      strongest = energy;
      best = midi;
    }
  }
  assert.ok(strongest > (.01 * samples.length) ** 2, `${time}s 缺少清晰音高`);
  return Math.round(best);
}

function checkMelody(audio, at, spacing, notes) {
  const heard = notes.map((_, i) => heardNote(audio, at + i * spacing));
  // 允许为适应杯声而整句升降八度。逐音折回会把 C、E、A 的上行误演成下行。
  const shift = 12 * Math.round((heard[0] - notes[0]) / 12);
  assert.deepEqual(heard, notes.map(n => n + shift), `${audio.sampleRate} Hz，${at}s 的杯声旋律`);
}

for (const [rate, style] of [[16000, 'polish'], [44100, 'instrument']]) {
  const up = [60, 64, 69], down = [...up].reverse();
  const hum = notes => {
    const raw = tone([], 0, 1, rate);
    notes.forEach((midi, i) => {
      const src = tone([i * .6], 440 * 2 ** ((midi - 69) / 12), 1, rate);
      for (let j = 0; j < raw.length; j++) raw.samples[j] += src.samples[j];
    });
    return take(raw, 'polish');
  };
  const cup = overtone => {
    const raw = tone([.1], 784, 9, rate);
    const ring = tone([.1], overtone, 23, rate);
    for (let j = 0; j < raw.length; j++) raw.samples[j] += .24 * ring.samples[j];
    return take(raw, style);
  };
  const a = hum(up), b = cup(2087), c = takes[2];
  assert.deepEqual(a.hits.map(hit => hit.midi), up);
  assert.equal(b.hits.length, 1);
  checkMelody(preview([a, b], 0, 1), 2.4, .6, up);
  checkMelody(preview([hum(down), b], 0, 1), 2.4, .6, down);
  checkMelody(local([a, b, c], 0).stems[1], 8.4, .3, up);

  // 模型谱和本机预览的旋律、落点有意不同。云端复奏要用模型写的音，仍取第二人的音色。
  const play = (melody, responder = b, kind = 'object') => {
    const lead = { ...score.parts[0], kind: 'sung', notes: melody.map((midi, i) =>
      ({ midi, step: 2 + i * 5, source: i, velocity: 90 })) };
    const answer = { ...score.parts[1], kind, notes: score.parts[1].notes.slice(0, responder.hits.length) };
    return render([a, responder, c], 0, { ...score, parts: [lead, answer, score.parts[2]] }).stems;
  };
  const original = play(down), reversed = play(up), changedCup = play(down, cup(2300));
  assert.ok(!audible(original[1], 8.4));
  checkMelody(original[1], 8.55, .375, down);
  checkMelody(reversed[1], 8.55, .375, up);
  checkMelody(changedCup[1], 8.55, .375, down);
  const ring = segment(original[1], 8.55), otherRing = segment(changedCup[1], 8.55);
  assert.ok(ring.some((value, i) => Math.abs(value - otherRing[i]) > .01));
  assert.deepEqual(segment(original[1], 2.4), segment(reversed[1], 2.4));
  assert.deepEqual(original[2].samples, reversed[2].samples);
  // 多次敲击与说话仍沿用各自音高，不能把语句切成三个字反复播放。
  for (const [other, kind] of [[takes[1], 'object'], [b, 'speech']]) {
    assert.deepEqual(play(up, other, kind)[1].samples, play(down, other, kind)[1].samples);
  }
}

// 每音 0.4 秒，相位连续、音量恒定。相邻半音必须在吸附到五声音阶前分开。
const rate = 48000;
const connected = tone([], 0, 1, rate);
const semitones = [64, 65, 67];
let phase = 0;
for (let i = 0; i < 1.2 * rate; i++) {
  const midi = semitones[Math.floor(i / (.4 * rate))];
  phase += 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / rate;
  connected.samples[i] = .4 * Math.sin(phase);
}
const singer = take(connected, 'polish');
const bell = take(tone([.1], 1046.5, 9, rate), 'instrument');
assert.deepEqual(singer.hits.map(hit => hit.midi), semitones);
assert.deepEqual(bell.hits.map(hit => hit.midi), [84]);
const highReply = audition([singer, bell], 0, 1);
assert.equal(highReply.melody, true);
checkMelody(highReply.buffer, 2.4, .45, semitones);

// 杯声带非整数泛音，泛音先消失。既不能把余响识别成新音头，也不能吞掉下一次敲击。
for (const starts of [[.237], [.237, 1.237]]) {
  const ringing = tone(starts, 784, 2, rate);
  const partial = tone(starts, 2087, 4, rate);
  for (let i = 0; i < ringing.length; i++) ringing.samples[i] += .4 * partial.samples[i];
  const cup = take(ringing, 'polish');
  assert.equal(cup.hits.length, starts.length);
  assert.equal(audition([singer, cup], 0, 1).melody, starts.length === 1);
}

// 固定种子的噪声单击没有主共振，仍能接节奏，不能显示为复奏。
const percussion = tone([], 0, 1, rate);
let seed = 9;
for (let i = 0; i < .2 * rate; i++) {
  seed = seed * 16807 % 2147483647;
  percussion.samples[i] = (seed / 2147483647 - .5) * Math.exp(-15 * i / rate);
}
const noise = take(percussion, 'instrument');
assert.deepEqual(noise.hits.map(hit => hit.midi), [0]);
const rhythmReply = audition([singer, noise], 0, 1);
assert.equal(rhythmReply.melody, false);
assert.ok(audible(rhythmReply.buffer, 2.4));
console.log('音头检测、连唱分音、杯声复奏、换录音、风格、选人、乐谱、和声、声部时序、单轨静音、本机合奏与预览、语音首尾检查通过');
