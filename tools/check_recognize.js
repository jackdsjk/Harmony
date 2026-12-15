// 模拟口技、哼唱和敲击。只在内存中分析，不打开设备或请求模型。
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
require('../web/profile.js');
require('../web/recognize.js');

const wave = cycles => Math.sin(2 * Math.PI * cycles);
const buffer = (rate, seconds) => new AudioBuffer({ sampleRate: rate, length: Math.round(rate * seconds) });

function analyze(raw) {
  const clean = HarmonyDenoise.clean(raw);
  const before = clean.samples.slice();
  const events = HarmonyRecognize.analyze(clean);
  const anchors = HarmonyScore.analyze(clean);
  assert.deepEqual(HarmonyRecognize.analyze(clean, anchors), events);
  assert.deepEqual(clean.samples, before);
  assert.ok(events.length >= 1 && events.length <= 6);
  assert.equal(Math.max(...events.map(e => e.level)), 100);
  events.forEach(({ ms, midi, voice, level, profile }, i) => {
    assert.ok(profile.duration > 0 && profile.duration <= raw.duration);
    assert.ok(Number.isInteger(ms) && ms >= 0 && ms < Math.min(3000, raw.duration * 1000));
    if (i) assert.ok(ms > events[i - 1].ms);
    assert.ok(Number.isInteger(level) && level >= 1 && level <= 100);
    if (['piano', 'marimba'].includes(voice)) {
      assert.ok(Number.isInteger(midi) && midi >= 28 && midi <= 108);
    } else {
      assert.ok(['kick', 'snare', 'hat'].includes(voice));
      assert.equal(midi, 0);
    }
  });
  return events;
}

// 低频浊音、高频气声、混有中频噪声的爆破音。连读时不留静音。
function rhythm(rate, voices, step, connected) {
  const raw = buffer(rate, .4 + voices.length * step);
  let seed = 39, previous = 0, mid = 0;
  const filter = 1 - Math.exp(-2 * Math.PI * 1800 / rate);
  voices.forEach((voice, j) => {
    const start = Math.round(rate * (.1 + j * step));
    for (let i = 0; i < Math.round(rate * step); i++) {
      const t = i / rate;
      seed = seed * 16807 % 2147483647;
      const noise = seed / 1073741824 - 1;
      const high = noise - previous;
      previous = noise;
      mid += filter * (noise - mid);
      const gain = connected ? .65 + .35 * Math.exp(-12 * t) : Math.exp(-11 * t);
      const phase = 130 * t + .2 * (1 - Math.exp(-35 * t));
      const sound = voice === 'kick' ? .4 * wave(phase) + .12 * wave(2 * phase) :
        voice === 'hat' ? .4 * high : .48 * mid + .17 * wave(810 * t) + .13 * wave(1480 * t);
      raw.samples[start + i] = gain * sound * Math.min(1, 1000 * t);
    }
  });
  return raw;
}

assert.throws(() => analyze(buffer(16000, .3)), { name: 'SilentInput' });
for (const rate of [16000, 44100, 48000]) {
  for (const voices of [['kick', 'hat', 'snare', 'hat'], ['snare', 'kick', 'hat', 'snare']]) {
    for (const step of [.2, .3]) for (const connected of [false, true]) {
      const events = analyze(rhythm(rate, voices, step, connected));
      assert.deepEqual(events.map(e => e.voice), voices);
      events.forEach(({ ms }, i) => assert.ok(Math.abs(ms - 100 - step * 1000 * i) <= 30));
    }
  }

  // 模拟普通话拟声的弱擦音和紧跟的元音。不能把同一个「次」拆成镲和底鼓。
  const spoken = buffer(rate, 1.2);
  const voices = ['kick', 'hat', 'snare', 'hat'];
  voices.forEach((voice, j) => {
    const start = Math.round((.08 + .23 * j) * rate);
    for (let i = 0; i < Math.round(rate * .19); i++) {
      const t = i / rate;
      const low = .29 * wave(190 * t);
      const air = .018 * (wave(4600 * t) + wave(5140 * t));
      spoken.samples[start + i] = voice === 'hat' ? (t < .09 ? air : low) :
        voice === 'kick' ? low + .09 * wave(570 * t) : .13 * low + .25 * wave(950 * t);
    }
  });
  assert.deepEqual(analyze(spoken).map(e => e.voice), voices);

  for (const duration of [.16, .3]) {
    const raw = buffer(rate, 1.2);
    [220, 329.63, 440].forEach((hz, j) => {
      const start = Math.round(rate * (.1 + .3 * j));
      for (let i = 0; i < Math.round(rate * duration); i++) {
        const t = i / rate;
        const tone = wave(hz * t) + .32 * wave(2 * hz * t) + .08 * wave(3 * hz * t);
        raw.samples[start + i] = .3 * tone * Math.sin(Math.PI * (t / duration) ** .75);
      }
    });
    assert.deepEqual(analyze(raw).map(e => [e.voice, e.midi]), [['piano', 57], ['piano', 64], ['piano', 69]]);
  }

  for (const [hz, midi] of [[784, 79], [1046.5, 84]]) {
    const cup = buffer(rate, .8);
    for (let i = 0; i < cup.length; i++) {
      const t = i / rate;
      cup.samples[i] = .38 * Math.exp(-8 * t) * wave(hz * t) + .14 * Math.exp(-15 * t) * wave(hz * 2.66 * t);
    }
    assert.deepEqual(analyze(cup).map(e => [e.voice, e.midi]), [['marimba', midi]]);
  }

  const click = buffer(rate, .01);
  click.samples[click.length - 1] = .01;
  assert.deepEqual(analyze(click).map(e => e.voice), ['snare']);
  // 落在分析窗中心前一毫秒的点击不能被切掉。持续下滑至另一音名不能误拆成两次击打。
  const impulse = buffer(rate, .2);
  impulse.samples[Math.round(.099 * rate)] = .5;
  const transient = HarmonyRecognize.analyze(impulse)[0];
  assert.ok(transient.ms <= 99 && transient.profile.duration > 0);
  const slide = buffer(rate, 1.1);
  for (let i = 0; i < slide.length; i++) {
    const t = i / rate;
    slide.samples[i] = .5 * Math.exp(-5 * t) * wave(110 * t + 3 * (1 - Math.exp(-20 * t)));
  }
  assert.deepEqual(analyze(slide).map(e => e.voice), ['kick']);
  const many = rhythm(rate, Array(8).fill('kick'), .25, false);
  for (let i = 0; i < many.length; i++) many.samples[i] *= .2 + .1 * Math.floor(4 * i / rate);
  const strongest = analyze(many);
  assert.equal(strongest.length, 6);
  strongest.forEach(({ ms }, i) => assert.ok(Math.abs(ms - 600 - 250 * i) <= 30));
}
console.log('模拟口技连读与变序、哼唱音高、敲杯共振、片尾单击和强弱排序通过');
