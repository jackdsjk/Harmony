// 音源请求和解码均在本机模拟。以不同频率的短音标记各乐器，直接检查输出波形。
const assert = require('node:assert/strict');
global.window = global;
global.AudioBuffer = class {
  constructor({ sampleRate, length, numberOfChannels = 1 }) {
    this.sampleRate = sampleRate;
    this.length = length;
    this.duration = length / sampleRate;
    this.numberOfChannels = numberOfChannels;
    this.samples = new Float32Array(length);
  }
  getChannelData(channel) {
    assert.equal(channel, 0);
    return this.samples;
  }
};

const roots = { kick: [36, 36, 36], snare: [38], hat: [42], piano: [48, 60], marimba: [72, 83] };
const drumHz = { kick: 90, snare: 560, hat: 2310 };
const pitch = midi => 440 * 2 ** ((midi - 69) / 12);
function tone(rate, hz, duration) {
  const out = new AudioBuffer({ sampleRate: rate, length: Math.round(rate * duration) });
  for (let i = 0; i < out.length; i++) out.samples[i] = .65 * Math.cos(2 * Math.PI * hz * i / rate);
  return out;
}

let requests = 0;
global.fetch = async (url, options) => {
  assert.equal(url, '/api/instruments');
  assert.equal(options.mode, 'same-origin');
  assert.equal(options.redirect, 'error');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.body, undefined);
  assert.equal(options.headers['X-Harmony-Kit'], '1');
  requests++;
  if (requests === 1) return { ok: false };
  const bank = {};
  for (const [voice, keys] of Object.entries(roots)) {
    bank[voice] = keys.map((midi, i) => ({ midi, wav: btoa(String.fromCharCode(midi, i)) }));
  }
  if (requests === 2) delete bank.hat;
  return { ok: true, json: async () => bank };
};
global.OfflineAudioContext = class {
  async decodeAudioData(data) {
    const [midi, index] = new Uint8Array(data);
    const voice = Object.keys(roots).find(key => roots[key].includes(midi));
    assert.ok(voice);
    if (voice === 'kick' && index) {
      const hz = index === 1 ? 60 : 150;
      const sound = tone(44100, hz, index === 1 ? .75 : .16);
      for (let i = 0; i < sound.length; i++) {
        const t = i / 44100;
        sound.samples[i] = (sound.samples[i] + .04 * index * Math.sin(4 * Math.PI * hz * t)) *
          Math.exp(-t * 2 / sound.duration);
      }
      return sound;
    }
    return tone(44100, drumHz[voice] ?? pitch(midi), .2);
  }
};
require('../web/pitchy.js');
require('../web/timbre.js');
require('../web/denoise.js');
require('../web/recognize.js');
require('../web/profile.js');
require('../web/match.js');
require('../web/kit.js');
require('../web/backing.js');
require('../web/score.js');

async function load() {
  const kit = HarmonyKit;
  assert.equal(kit.ready(), false);
  // 请求失败、缺少一种乐器都不能给出部分音源。并发点击合并，失败后手动重试。
  for (const count of [1, 2]) {
    await Promise.all([assert.rejects(kit.load(), /kit/), assert.rejects(kit.load(), /kit/)]);
    assert.equal(requests, count);
    assert.equal(kit.ready(), false);
  }
  await Promise.all([kit.load(), kit.load()]);
  assert.equal(kit.ready(), true);
  await kit.load();
  assert.equal(requests, 3);
}

// 用波形正向过零间隔测音高，不读取乐器模块的移调参数。
function checkNote(buffer, time, hz) {
  const src = buffer.samples, rate = buffer.sampleRate;
  const start = Math.round(rate * time);
  assert.ok(Math.abs(src[start]) > .05, `${time}s 缺少起音`);
  const crossings = [];
  for (let i = start; i < start + rate * .085; i++) {
    if (src[i] <= 0 && src[i + 1] > 0) crossings.push(i - src[i] / (src[i + 1] - src[i]));
  }
  const heard = rate * (crossings.length - 1) / (crossings.at(-1) - crossings[0]);
  assert.ok(Math.abs(heard / hz - 1) < .002, `${time}s 期望 ${hz} Hz，实际 ${heard} Hz`);
}

const beat = ['kick', 'hat', 'snare', 'hat'].map((voice, i) =>
  ({ voice, ms: [107, 341, 631, 953][i], midi: 0, level: [100, 68, 80, 22][i] }));
function preview(rate) {
  const play = events => HarmonyKit.preview(rate, events);
  for (const order of [beat, [beat[2], beat[0], beat[1], beat[3]]]) {
    const events = order.map((event, i) => ({ ...event, ms: beat[i].ms }));
    const out = play(events);
    assert.ok(out.samples.every(x => Math.abs(x) < 1));
    events.forEach(({ ms, voice }, i) => {
      const at = (ms - events[0].ms) / 1000;
      if (i) assert.equal(out.samples[Math.round(rate * at) - 1], 0);
      checkNote(out, at, drumHz[voice]);
    });
  }
  const hits = play(beat).samples;
  assert.ok(hits[Math.round(rate * .234)] > 1.8 * hits[Math.round(rate * .846)]);
  const single = play([beat[0]]);
  checkNote(single, 0, drumHz.kick);
  assert.ok(single.duration >= .5 && single.samples.slice(.2 * rate).every(x => x === 0));
  for (const [voice, keys, shift] of [['piano', [60, 64, 67], 0], ['marimba', [55, 59, 62], 12]]) {
    const melody = play(keys.map((midi, i) => ({ voice, midi, level: 85, ms: 81 + i * 450 })));
    keys.forEach((midi, i) => checkNote(melody, .45 * i, pitch(midi + shift)));
  }
}

function render() {
  const lead = [60, 64, 67].map((midi, i) => ({ voice: 'piano', midi, ms: 600 * i, level: 85 }));
  const cup = [{ voice: 'marimba', midi: 79, ms: 0, level: 90 }];
  const takes = [lead, cup, beat].map((events, i) => ({
    style: 'band', clean: tone(16000, 183 + i * 50, 2.4), events,
    hits: events.map(({ ms, midi, level }) => ({ ms, midi, level }))
  }));
  const score = {
    groove: 'straight',
    chords: Array.from({ length: 8 }, () => ({ root: 48, mood: 'major' })),
    parts: takes.map(({ events }, i) => ({
      kind: ['sung', 'object', 'speech'][i], brightness: 55, decay: 40,
      notes: events.map(({ midi, level, voice }, j) =>
        ({ step: j * 4, source: i === 2 ? 0 : j, voice, midi: midi || 60, velocity: level }))
    }))
  };
  const original = HarmonyScore.render(takes, 0, score);
  const changed = takes.map((take, i) => ({ ...take, clean: tone(16000, 415 + i * 103, 2.4) }));
  const same = HarmonyScore.render(changed, 0, score);
  // 保持乐谱，改变全部玩家的波形。语音、敲击和哼唱均不应混入任何一个采样点。
  assert.deepEqual(same.mix.samples, original.mix.samples);
  original.stems.forEach((stem, i) => {
    assert.deepEqual(stem.samples, same.stems[i].samples);
    assert.ok(stem.samples.every(x => Math.abs(x) < 1));
  });
  lead.forEach(({ midi }, i) => checkNote(original.stems[0], .6 * i, pitch(midi)));
  checkNote(original.stems[1], 2.4, pitch(79));
  assert.equal(original.melody, true);
  lead.forEach(({ midi }, i) => checkNote(original.stems[1], 8.4 + .3 * i, pitch(midi + 12)));
  const local = HarmonyScore.local(takes, 0);
  assert.deepEqual(local.mix.samples, HarmonyScore.local(changed, 0).mix.samples);
  assert.deepEqual(HarmonyScore.preview(takes, 0, 2).samples, HarmonyScore.preview(changed, 0, 2).samples);
  checkNote(local.stems[1], 2.4, pitch(79));
  assert.equal(local.stems[1].samples[Math.round(3 * local.mix.sampleRate)], 0);
  const drums = original.stems[2];
  beat.forEach(({ voice }, i) => checkNote(drums, 4.8 + .6 * i, drumHz[voice]));
  const edit = change => {
    const next = structuredClone(score);
    Object.assign(next.parts[2].notes[0], change);
    const result = HarmonyScore.render(takes, 0, next);
    assert.notDeepEqual(original.mix.samples, result.mix.samples);
    return result.stems[2];
  };
  checkNote(edit({ voice: 'snare' }), 4.8, drumHz.snare);
  const at = Math.round(4.8 * drums.sampleRate);
  assert.ok(edit({ velocity: 25 }).samples[at] < drums.samples[at] * .5);
  const delayed = edit({ step: 2 });
  assert.equal(delayed.samples[at], 0);
  checkNote(delayed, 5.1, drumHz.kick);
}

// 三个同类起音。低而长、轻而短，以及一个向下滑的鼓音，中间刻意留不等长的停顿。
function drumTake(rate) {
  const raw = tone(rate, 0, 2);
  raw.samples.fill(0);
  for (const [at, from, to, duration, level] of [
    [.08, 60, 60, .62, .45], [.91, 150, 150, .15, .21], [1.22, 162, 82, .48, .32]
  ]) {
    for (let i = 0; i < duration * rate; i++) {
      const t = i / rate, cycles = from * t + .5 * (to - from) * t * t / duration;
      raw.samples[Math.round(at * rate) + i] = level * Math.exp(-2 * t / duration) * Math.sin(2 * Math.PI * cycles);
    }
  }
  const clean = HarmonyDenoise.clean(raw);
  const events = HarmonyRecognize.analyze(clean);
  const hits = events.map(({ ms, level, midi, voice }) => ({ ms, level, midi, voice }));
  return { style: 'band', clean, events, hits };
}

function interval(buffer, at, seconds) {
  const rate = buffer.sampleRate;
  return buffer.samples.subarray(Math.round(at * rate), Math.round((at + seconds) * rate));
}

function expressive(rate) {
  const { events } = drumTake(rate);
  const [low, high, glide] = events;
  assert.deepEqual(events.map(e => e.voice), ['kick', 'kick', 'kick']);
  assert.equal(HarmonyKit.options(low)[0].id, 1);
  assert.equal(HarmonyKit.options(high)[0].id, 2);
  const render = e => HarmonyKit.preview(rate, [e]);
  const preview = HarmonyKit.preview(rate, events);
  for (const [event, length] of [[low, .62], [high, .15], [glide, .48]]) {
    const result = render(event);
    assert.ok(Math.abs(result.duration - length) < .018);
    const at = (event.ms - low.ms) / 1000;
    const heard = interval(preview, at, result.duration - .005);
    assert.deepEqual(heard, result.samples.subarray(0, heard.length));
    assert.ok(result.samples.every(x => Math.abs(x) < 1));
  }
  const freq = (b, at, seconds) => HarmonyProfile.measure(interval(b, at, seconds), rate).hz;
  assert.ok(Math.abs(freq(preview, .05, .25) - 60) < 2);
  assert.ok(Math.abs(freq(preview, .85, .1) - 150) < 3);
  assert.ok(freq(render(glide), .04, .09) > 135);
  assert.ok(freq(render(glide), .34, .09) < 110 && freq(render(glide), .34, .09) > 85);
  const peak = a => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  assert.ok(peak(render(low).samples) > peak(render(high).samples));
  assert.ok(peak(interval(render(low), .04, .12)) > 2 * peak(interval(render(low), .45, .12)));
  assert.equal(peak(interval(preview, .66, .14)), 0);
  assert.notDeepEqual(render({ ...low, choice: 0 }).samples, render(low).samples);
  // 音高与时长独立，强制选短源重放长音仍有尾声。闭镲不跟随元音基频变调。
  const extended = render({ ...low, choice: 2 });
  assert.ok(peak(interval(extended, .51, .05)) > .03);
  const air = { ...glide, voice: 'hat' };
  assert.deepEqual(render(air).samples, render({ ...air, profile: { ...air.profile, hz: 0 } }).samples);
  const hum = { ...high, midi: 50, voice: 'piano' };
  assert.ok(Math.abs(freq(render(hum), .02, .1) - 150) < 2);
}

function ensemble() {
  const take = drumTake(16000);
  const takes = [take, take, take];
  const notes = take.hits.map(({ level, voice }, i) => ({
    voice, midi: 60, velocity: level, source: i, step: i * 4
  }));
  const score = { groove: 'swing', parts: takes.map(() => ({ notes, decay: 50, brightness: 55 })),
    chords: Array.from({ length: 8 }, () => ({ root: 48, mood: 'major' })) };
  const before = JSON.stringify(score);
  const mixed = HarmonyScore.render(takes, 0, score);
  const local = HarmonyScore.local(takes, 0);
  assert.equal(JSON.stringify(score), before);
  assert.equal(mixed.mix.duration, 19.2);
  assert.deepEqual(mixed.stems[0].samples, local.stems[0].samples);
  const silent = (b, t, length = .04) => interval(b, t, length).every(v => v === 0);
  for (const [i, at, scale] of [[0, 0, 1], [0, 7.2, .5], [1, 8.4, .5], [0, 9.6, 1], [2, 12, 1], [1, 14.4, 1]]) {
    const track = mixed.stems[i];
    assert.equal(silent(track, at + .84 * scale), false);
    assert.equal(silent(track, at + .73 * scale, .03), true);
  }
  assert.equal(silent(mixed.stems[0], 16.8, 1.8), true);
  assert.equal(silent(mixed.stems[0], 18.6), false);
  const changed = takes.map(t => ({ ...t, clean: tone(16000, 423, 2) }));
  assert.deepEqual(mixed.mix.samples, HarmonyScore.render(changed, 0, score).mix.samples);
  assert.deepEqual(HarmonyScore.preview(takes, 0, 2).samples, HarmonyScore.preview(changed, 0, 2).samples);
  const selected = { ...take, events: take.events.map((e, i) => i ? e : { ...e, choice: 0 }) };
  const alt = HarmonyScore.render([selected, take, take], 0, score);
  assert.notDeepEqual(mixed.stems[0].samples, alt.stems[0].samples);
  assert.deepEqual(mixed.stems[1].samples, alt.stems[1].samples);
  // 模型改变来源顺序时采用谱面落点，首声引用短促高音，次声引用长低音。
  const edited = structuredClone(score);
  edited.parts[0].notes = [{ ...notes[0], source: 1 }, { ...notes[1], source: 0 }];
  const track = HarmonyScore.render(takes, 0, edited).stems[0];
  assert.ok(Math.abs(HarmonyProfile.measure(interval(track, .015, .12), 16000).hz - 150) < 3);
  assert.equal(silent(track, .25, .35), true);
  assert.ok(Math.abs(HarmonyProfile.measure(interval(track, .64, .3), 16000).hz - 60) < 2);
}

load().then(() => {
  for (const rate of [16000, 44100, 48000]) preview(rate);
  render();
  for (const rate of [16000, 44100, 48000]) expressive(rate);
  ensemble();
  console.log('音源重试、同类检索、单击、滑音、长短强弱、手选音色、合奏与问答时机、换谱和原录音隔离通过');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
