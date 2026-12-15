// 云端乐谱的演奏器。仅使用本轮音频，既不补写缺失的声部，也不缓存生成结果。
(() => {
  const { strikes, pitchReader, ringPitch, polish } = window.HarmonyTimbre;
  const tau = Math.PI * 2;
  const hz = midi => 440 * 2 ** ((midi - 69) / 12);
  const bar = 2.4; // 100 BPM，4/4

  function pitch(pitchAt, start, rate) {
    // 等起音稳定后再测，取多帧的中位数，跳过无稳定音高的瞬态。
    const estimates = [0.01, 0.034, 0.058]
      .map(t => pitchAt(start + Math.round(t * rate)))
      .filter(Boolean).sort((a, b) => a - b);
    if (estimates.length < 2) return 0;
    const mid = estimates[Math.floor(estimates.length / 2)];
    if (estimates.filter(x => Math.abs(x / mid - 1) < .07).length < 2) return 0;
    return 69 + 12 * Math.log2(mid / 440);
  }

  function analyze(raw) {
    const src = raw.getChannelData(0);
    const rate = raw.sampleRate;
    let peak = 0, clipped = 0;
    for (let i = 0; i < src.length; i++) {
      if (Math.abs(src[i]) > Math.abs(src[peak])) peak = i;
      if (Math.abs(src[i]) >= .99) clipped++;
    }
    if (!src.length || Math.abs(src[peak]) < .004) throw new DOMException('没有声音', 'SilentInput');
    if (clipped > src.length * .025) throw new DOMException('录音失真', 'TooLoud');
    const events = strikes(src, rate);
    const pitchAt = pitchReader(src, rate);
    // WAV 上传前重采样至 16 kHz，音头须始终落在其末帧之前。
    const lastMs = Math.max(0, Math.min(2999, Math.floor(raw.duration * 1000) - 1));
    // 极短的一次点击可能落在整帧能量阈值以下，保留峰值前的起音。
    if (!events.length) events.push({ start: Math.max(0, peak - Math.round(.01 * rate)) });
    const energy = (start, stop) => {
      let sum = 0;
      for (let i = Math.max(0, start); i < Math.min(src.length, stop); i++) sum += src[i] ** 2;
      return sum;
    };
    const windowSize = Math.round(.06 * rate);
    const powers = [];
    for (let i = 0; i + windowSize <= src.length; i += windowSize) {
      powers.push(energy(i, i + windowSize));
    }
    powers.sort((a, b) => a - b);
    const floor = powers[Math.floor(powers.length * .2)] || 0;
    const hits = [];
    for (const { start, attack } of events) {
      const after = energy(start, start + windowSize);
      const before = energy(start - windowSize, start);
      if (after < 2 * floor && powers.at(-1) > 4 * floor) continue;
      const estimate = Math.round(pitch(pitchAt, start, rate));
      const midi = estimate >= 28 && estimate <= 108 ? estimate : 0;
      const last = hits.at(-1);
      // 敲杯余响的泛音会漂移。只有重新发力或持续音的音高改变才另计一声。
      if (last && after < 1.4 * before &&
          (after < .52 * before || !midi || !last.midi || midi === last.midi)) continue;
      const ms = Math.min(lastMs, Math.round(1000 * start / rate));
      // 非整数泛音消退时，周期检测会突然换音。若无新起音且共振峰没变，仍是同一次敲击。
      if (last && !attack) {
        const ring = ringPitch(raw, ms);
        if (ring && Math.abs(ring - ringPitch(raw, last.ms)) < .5) continue;
      }
      hits.push({ ms, midi, level: Math.sqrt(after) });
    }
    if (!hits.length) hits.push({ ms: Math.min(lastMs, Math.floor(1000 * peak / rate)), midi: 0, level: 1 });
    if (hits.length === 1) {
      const ring = Math.round(ringPitch(raw, hits[0].ms));
      if (ring) hits[0].midi = ring;
    }
    hits.sort((a, b) => b.level - a.level);
    const loudest = hits[0].level || 1;
    return hits.slice(0, 6).map(({ ms, midi, level }) =>
      ({ ms, midi, level: Math.max(1, Math.round(100 * level / loudest)) })
    ).sort((a, b) => a.ms - b.ms);
  }

  // 每个音头只解析一次。测量原录音的高频分量，给八音盒保留实物的明暗与冲击感。
  function prepare({ raw, hits }, spoken) {
    const rate = raw.sampleRate;
    const src = polish(raw).getChannelData(0);
    if (spoken) {
      // 语音保留为整句，裁掉首尾低电平并留少量气口，不能按音头拆字。
      let peak = .01, begin = 0, end = src.length;
      for (const x of src) peak = Math.max(peak, Math.abs(x));
      while (begin < end && Math.abs(src[begin]) < peak * .035) begin++;
      while (end > begin && Math.abs(src[end - 1]) < peak * .035) end--;
      const margin = Math.round(rate * .02);
      return { rate, samples: src.subarray(Math.max(0, begin - margin), Math.min(raw.length, end + margin)),
        gain: Math.min(12, .64 / peak) };
    }
    const pitchAt = pitchReader(raw.getChannelData(0), rate);
    return hits.map(({ ms, midi }, i) => {
      const begin = Math.round(ms * rate / 1000);
      const end = hits[i + 1] ? Math.round(hits[i + 1].ms * rate / 1000) : raw.length;
      const samples = src.subarray(begin, end);
      let peak = .01, energy = 0, high = 0;
      for (let j = 0; j < samples.length; j++) {
        const value = samples[j];
        peak = Math.max(peak, Math.abs(value));
        energy += value ** 2;
        high += (value - (samples[j - 1] || 0)) ** 2;
      }
      const edge = Math.min(1, Math.sqrt(high / (energy || 1)) * rate / 12000);
      const ring = hits.length === 1 ? ringPitch(raw, ms) : 0;
      const tuning = ring || (midi && (pitch(pitchAt, begin, rate) || midi));
      return { rate, samples, edge, tuning, ring, gain: Math.min(30, .9 / peak) };
    });
  }

  function speak(dst, rate, voice, onset) {
    const { rate: sourceRate, samples, gain } = voice;
    const length = Math.round(samples.length * rate / sourceRate);
    // 最多加速 25%，不截尾字。半小节装不下时由乐音完整回应，齐收只奏和声。
    if (dst.length <= rate * .6 || length > dst.length * 1.25) return;
    const start = Math.min(onset, Math.max(0, dst.length - length));
    const count = Math.min(length, dst.length);
    for (let i = 0; i < count; i++) {
      const pos = i * samples.length / count;
      const a = Math.floor(pos);
      const value = samples[a] + ((samples[a + 1] || 0) - samples[a]) * (pos - a);
      dst[start + i] = value * gain * Math.min(1, i / (.006 * rate), (count - i) / (.012 * rate));
    }
  }

  // 第一位给旋律，第二位给单次敲击。独奏和第三位选人接话始终使用各自的原谱。
  function melodyReply(lead, reply, grains) {
    if (grains.length !== 1 || !grains[0].ring) return null;
    if (lead.kind && (lead.kind !== 'sung' || reply.kind !== 'object')) return null;
    const pitches = lead.notes.map(n => n.midi);
    if (new Set(pitches).size < 2 || lead.notes.some(n => n.echo || n.unpitched)) return null;
    // 整句移到杯声附近，逐音选择最近的八度会让上行变成下行。
    const center = (Math.max(...pitches) + Math.min(...pitches)) / 2;
    const shift = 12 * Math.round((Math.min(92, grains[0].ring) - center) / 12);
    const notes = lead.notes.map(({ step, midi, velocity }) =>
      ({ step, midi: midi + shift, velocity, source: 0 }));
    return { ...reply, notes, melody: true };
  }

  function phrase(rate, grains, instrument, part, groove, rhythm = part.notes, duration = bar) {
    const result = new Float32Array(Math.round(rate * duration));
    const offset = step => Math.round(rate * duration / bar *
      (step * .15 + (groove === 'swing' && step % 2 ? .04 : 0)));
    const spoken = !instrument && part.kind === 'speech';
    if (spoken) speak(result, rate, grains, offset(rhythm[0].step));
    // 不颠倒润色人声的咬字顺序。第三人的素材不够时延用相邻音头，避免句尾跳回句首。
    const sources = part.notes.map(note => note.source);
    if (!instrument) sources.sort((a, b) => a - b);
    rhythm.forEach(({ step, velocity }, n) => {
      // 问答处沿用起句的重音和落点，音头索引始终属于当前演奏者。
      const index = Math.floor(n * part.notes.length / rhythm.length);
      const note = part.notes[index];
      const start = offset(step);
      const end = offset(rhythm[n + 1]?.step ?? 16);
      const count = Math.min(end - start, Math.round(rate * (0.34 + .014 * part.decay)));
      const level = .18 + .006 * Math.sqrt(note.velocity * velocity);
      const angle = tau * hz(note.midi);
      const decay = .08 + part.decay * .004;
      if (spoken || (!instrument && note.echo && rhythm === part.notes)) {
        // 问答节奏由和声强调，不随每个落点重播字词。
        for (let i = 0; i < count; i++) {
          const t = i / rate;
          const tone = Math.sin(angle * t) + .003 * part.brightness * Math.sin(angle * 2 * t);
          result[start + i] += .32 * level * tone * Math.exp(-t / decay) *
            Math.min(1, t * 240, (count - i) / (.015 * rate));
        }
        return;
      }
      const grain = grains[sources[index]];
      const { samples, tuning, edge } = grain;
      const bright = .55 * (part.brightness / 100) + .45 * edge;
      // 把谱面音高折回录音附近的八度，按实测基频微调，不把低音人声推成尖声。
      const delta = tuning ? note.midi - tuning : 0;
      const speed = grain.rate / rate * 2 ** (delta / 12 - (part.melody ? 0 : Math.round(delta / 12)));
      const filter = 1 - Math.exp(-tau * (1400 + 9800 * bright) / rate);
      let body = 0;
      for (let i = 0; i < count; i++) {
        const pos = i * speed;
        const a = Math.floor(pos);
        const frac = pos - a;
        const value = (samples[a] || 0) * (1 - frac) + (samples[a + 1] || 0) * frac;
        body += filter * (value - body);
        const t = i / rate;
        const tail = Math.exp(-t / decay);
        const phase = angle * t;
        const tone = Math.sin(phase) + bright * tail * (.58 * Math.sin(phase * 2.01) +
          .32 * tail * Math.sin(phase * 4.08));
        const source = body * grain.gain * Math.min(1, Math.max(0, samples.length - pos) / (.006 * grain.rate));
        const sound = part.melody ? .85 * source + (instrument ? .32 : .08) * tone * tail : instrument
          ? .57 * source * Math.exp(-t * (tuning ? 4 : 9)) + .48 * tone * tail
          : .82 * source + (tuning ? .11 : .25) * tone * tail;
        result[start + i] = Math.tanh(level * sound) * Math.min(1, t * 1250, (count - i) / (.015 * rate));
      }
    });
    return result;
  }

  function accompany(dst, rate, start, chord, groove, duration = bar) {
    const root = hz(chord.root);
    const third = { major: 4, minor: 3, sus2: 2, sus4: 5 }[chord.mood];
    const middle = hz(chord.root + third);
    const fifth = hz(chord.root + 7);
    for (let i = 0; i < Math.round(rate * duration); i++) {
      const t = i / rate;
      const beat = (i % Math.round(rate * .6)) / rate;
      const attack = Math.min(1, beat * 120, Math.max(0, .6 - beat) * 50);
      const phase = tau * t;
      const keys = Math.sin(phase * 2 * root) + Math.sin(phase * 2 * middle) + Math.sin(phase * 2 * fifth);
      const sustain = groove === 'pulse' ? attack * Math.exp(-beat * 4) : Math.exp(-t * 1.3);
      const bass = Math.sin(phase * root) * attack * Math.exp(-beat * 4);
      const kick = Math.sin(tau * (beat * 51 + 1 - Math.exp(-beat * 50))) * Math.exp(-beat * 24);
      dst[start + i] += (.045 * keys * sustain + .1 * bass + .11 * kick) *
        Math.min(1, t * 120, (duration - t) * 30);
    }
  }

  function buffer(rate, bars) {
    return new AudioBuffer({ sampleRate: rate, length: Math.round(bars * bar * rate), numberOfChannels: 1 });
  }

  // 仅供本机试听与示例，不参与云端合奏。按起音落在最近的十六分音符上。
  function localPart(hits) {
    const span = Math.max(2100, hits.at(-1).ms - hits[0].ms);
    let previous = -1;
    const notes = hits.map(({ ms, midi, level }, n) => {
      const at = Math.round(14 * (ms - hits[0].ms) / span);
      previous = Math.min(16 - hits.length + n, Math.max(previous + 1, at));
      return { step: previous, source: n, midi: midi || [67, 69, 72, 69][n % 4],
        unpitched: !midi, velocity: 45 + level * .5 };
    });
    if (notes.length === 1) {
      // 单次起音保留一个主重音，后两个弱音沿用同一音色，发展出简短的旋律。
      const root = notes[0].midi;
      const direction = root > 76 ? -1 : 1;
      notes.push({ step: 4, source: 0, midi: root + 4 * direction, velocity: 45, echo: true },
        { step: 8, source: 0, midi: root + 7 * direction, velocity: 35, echo: true });
    }
    return { notes, brightness: 50, decay: 55 };
  }

  function local(takes, target) {
    const clips = takes.map(t => ({ ...t, hits: t.hits || analyze(t.raw) }));
    return render(clips, target, {
      parts: clips.map(t => localPart(t.hits)),
      chords: [48, 45, 41, 43, 48, 45, 43, 48].map(root =>
        ({ root, mood: root === 45 ? 'minor' : 'major' })),
      groove: 'straight'
    });
  }

  function audition(takes, target, respondent) {
    const start = respondent === 2 ? target : 0;
    const rate = Math.min(48000, takes[start].raw.sampleRate);
    const result = buffer(rate, 2);
    const dst = result.getChannelData(0);
    let lead, reply;
    for (const [i, id] of [start, respondent].entries()) {
      const take = takes[id];
      const hits = take.hits || analyze(take.raw);
      const part = localPart(hits);
      lead ??= part;
      const grains = prepare({ raw: take.raw, hits });
      if (i === 1 && respondent === 1) reply = melodyReply(lead, part, grains);
      const samples = phrase(rate, grains, take.style === 'instrument', reply || part, 'straight', lead.notes);
      const at = Math.round(i * bar * rate);
      dst.set(samples, at);
      accompany(dst, rate, at, { root: 48, mood: 'sus2' }, 'straight');
    }
    for (let i = 0; i < dst.length; i++) dst[i] = .94 * Math.tanh(dst[i] * 1.25);
    return { buffer: result, melody: !!reply };
  }

  const preview = (...args) => audition(...args).buffer;

  function render(takes, target, score) {
    const rate = Math.min(48000, takes[0].raw.sampleRate);
    const frame = t => Math.round(t * rate);
    const { parts, groove, chords } = score;
    const backing = new Float32Array(frame(bar * 8));
    chords.forEach((chord, b) => {
      if (b < 7) accompany(backing, rate, frame(b * bar), chord, groove);
      else accompany(backing, rate, frame(18.6), chord, groove, .6);
    });
    let reply;
    const stems = takes.map((take, i) => {
      const stem = buffer(rate, 8);
      const track = stem.getChannelData(0);
      const grains = prepare(take, parts[i].kind === 'speech' && take.style !== 'instrument');
      const play = (part, rhythm, duration) =>
        phrase(rate, grains, take.style === 'instrument', part, groove, rhythm, duration);
      const solo = play(parts[i]);
      track.set(solo, frame(i * bar));
      // 第四小节一问一答，各两拍。第五、六小节完整呈现选中的节奏与第三人的回应。
      if (i === 1) reply = melodyReply(parts[0], parts[1], grains);
      if (i < 2) track.set(play(reply || parts[i], parts[0].notes, 1.2), frame(7.2 + 1.2 * i));
      if (i === target) track.set(solo, frame(9.6));
      if (i === 2) track.set(play(parts[i], parts[target].notes), frame(12));
      track.set(solo, frame(14.4));
      // 第八小节空三拍，每人在最后一拍齐收，语音用和声代替零碎字词。
      const last = { ...parts[i].notes.at(-1), step: 0 };
      const ending = { ...parts[i], notes: [last] };
      track.set(play(ending, ending.notes, .6), frame(18.6));
      return stem;
    });

    // 每次都从同一份伴奏与独立声部重新混音，然后限幅。删去某轨不会改变其他轨增益。
    function mixWithout(id) {
      const mix = buffer(rate, 8);
      const dst = mix.getChannelData(0);
      dst.set(backing);
      const ensemble = frame(14.4);
      stems.forEach((stem, person) => {
        if (person === id) return;
        const samples = stem.getChannelData(0);
        for (let i = 0; i < dst.length; i++) dst[i] += samples[i] * (i < ensemble ? 1 : .58);
      });
      for (let i = 0; i < dst.length; i++) dst[i] = .94 * Math.tanh(dst[i] * 1.25);
      return mix;
    }
    return { mix: mixWithout(-1), stems, mixWithout, melody: !!reply };
  }

  window.HarmonyScore = { analyze, render, audition, preview, local };
})();
