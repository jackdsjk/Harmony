// VCSL 实录演奏。只接收乐谱、音源和输出时钟，不接收玩家录音。
(() => {
  const names = { kick: '底鼓', hat: '闭镲', snare: '军鼓', piano: '钢琴', marimba: '马林巴' };
  const tuned = voice => voice === 'piano' || voice === 'marimba';
  let bank, loading;

  async function download() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    try {
      const res = await fetch('/api/instruments', {
        headers: { 'X-Harmony-Kit': '1' }, mode: 'same-origin', redirect: 'error',
        cache: 'no-store', signal: controller.signal
      });
      if (!res.ok) throw Error('kit');
      const data = await res.json();
      const decoder = new OfflineAudioContext(1, 1, 44100);
      const entries = await Promise.all(Object.keys(names).map(async voice => {
        const list = data[voice];
        if (!Array.isArray(list) || !list.length) throw Error('kit');
        const sources = await Promise.all(list.map(async ({ midi, wav }) => {
          const bytes = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
          const clip = await decoder.decodeAudioData(bytes.buffer);
          if (!Number.isInteger(midi) || !clip.length || clip.numberOfChannels !== 1) throw Error('kit');
          const samples = clip.getChannelData(0), rate = clip.sampleRate;
          return { midi, rate, samples, profile: window.HarmonyProfile.measure(samples, rate) };
        }));
        return [voice, sources];
      }));
      bank = Object.fromEntries(entries);
    } finally {
      clearTimeout(timer);
    }
  }

  function load() {
    if (bank) return Promise.resolve();
    return loading ??= download().finally(() => { loading = null; });
  }

  function options(event) {
    return window.HarmonyMatch.options({ ...event, original: event.midi }, bank[event.voice]);
  }

  // 仅当整句超出音源的自然音区时才移八度，保留音程和方向。
  function shifts(notes) {
    const result = {};
    for (const voice of ['piano', 'marimba']) {
      const pitches = notes.filter(n => n.voice === voice).map(n => n.midi);
      if (!pitches.length) continue;
      const center = (Math.min(...pitches) + Math.max(...pitches)) / 2;
      const low = voice === 'piano' ? 41 : 65;
      const high = voice === 'piano' ? 72 : 92;
      result[voice] = center < low ? 12 * Math.ceil((low - center) / 12) :
        center > high ? -12 * Math.ceil((center - high) / 12) : 0;
    }
    return result;
  }

  function strike(dst, rate, start, voice, midi, length, gain) {
    const list = bank?.[voice];
    if (!Array.isArray(list)) throw Error('kit');
    const source = list.reduce((a, b) => Math.abs(b.midi - midi) < Math.abs(a.midi - midi) ? b : a);
    const speed = source.rate / rate * (tuned(voice) ? 2 ** ((midi - source.midi) / 12) : 1);
    const count = Math.min(length, dst.length - start, Math.floor((source.samples.length - 1) / speed));
    const fade = Math.min(count / 3, rate * (tuned(voice) ? .065 : .018));
    for (let i = 0; i < count; i++) {
      const pos = i * speed, a = Math.floor(pos);
      const x = source.samples[a] + (source.samples[a + 1] - source.samples[a]) * (pos - a);
      dst[start + i] += x * gain * Math.min(1, (count - i - 1) / fade);
    }
  }

  function perform(dst, rate, notes, decay) {
    const shift = shifts(notes);
    notes.forEach((note, i) => {
      const { at, midi, voice, velocity } = note;
      const start = Math.round(at * rate);
      const gain = .78 * (velocity / 100) ** .72;
      if (note.profile) {
        window.HarmonyMatch.play(dst, rate, start, note, bank[voice], gain);
        return;
      }
      const gap = (notes[i + 1]?.at ?? Infinity) - at;
      // 不截掉上一击的尾音。琴音到下一次落键自然收尾，鼓与镲允许叠响。
      const sustain = tuned(voice) ? Math.min(.45 + decay * .012, gap + .09) : .35 + decay * .009;
      strike(dst, rate, start, voice, midi + (shift[voice] || 0), Math.round(rate * sustain), gain);
    });
    for (let i = 0; i < dst.length; i++) dst[i] = Math.tanh(dst[i]);
  }

  function preview(rate, events) {
    // 试听复现本人轻重和间隔，不量化到合奏节拍，也不为单击补音。
    const notes = events.map(e => ({ ...e, original: e.midi, at: (e.ms - events[0].ms) / 1000, velocity: e.level }));
    const last = notes.at(-1);
    const tail = last.profile ? Math.max(.045, last.profile.duration) :
      { kick: .85, snare: .65, hat: .5, marimba: 1.2, piano: 1.4 }[last.voice];
    const out = new AudioBuffer({ numberOfChannels: 1, sampleRate: rate, length: Math.ceil(rate * (last.at + tail)) });
    perform(out.getChannelData(0), rate, notes, 80);
    return out;
  }

  function phrase(rate, part, groove, rhythm = part.notes, duration = 2.4) {
    const dst = new Float32Array(Math.round(rate * duration));
    const notes = rhythm.map(({ step, at, velocity }, i) => {
      const note = part.notes[Math.floor(i * part.notes.length / rhythm.length)];
      const time = at ?? (.15 * step + (groove === 'swing' && step % 2 ? .04 : 0));
      // 半小节问答等比例收紧尾音和间隔，避免前一声的余响填掉原来的停顿。
      const scale = duration === 1.2 ? .5 : 1;
      const length = note.profile && note.profile.duration * scale * (note.scale ?? 1);
      return { ...note, at: duration / 2.4 * time, length, velocity: Math.sqrt(note.velocity * velocity) };
    });
    perform(dst, rate, notes, part.decay);
    return dst;
  }

  window.HarmonyKit = { names, load, options, preview, phrase, strike, ready: () => !!bank };
})();
