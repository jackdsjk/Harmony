// 只将本轮已授权的三段降噪音频发往同源服务。原声、文件名和元数据留在本机。
(() => {
  async function status() {
    if (!/^https?:$/.test(location.protocol)) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch('/api/status', { cache: 'no-store', signal: controller.signal });
      const info = res.ok && await res.json();
      if (info?.configured !== true || !['astra', 'gemini'].includes(info.provider) ||
          typeof info.host !== 'string' || !/^[a-z0-9.-]+(:[0-9]+)?$/.test(info.host) ||
          !/^[0-9a-f]{32}$/.test(info.route)) return null;
      return { name: info.provider === 'astra' ? 'Astra' : 'Gemini', provider: info.provider,
        host: info.host, route: info.route };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function encode(clean) {
    const rate = 16000;
    const length = Math.min(3 * rate, Math.ceil(rate * clean.duration));
    const offline = new OfflineAudioContext(1, length, rate);
    const input = offline.createBufferSource();
    input.buffer = clean;
    input.connect(offline.destination);
    input.start();
    const pcm = (await offline.startRendering()).getChannelData(0);
    const wav = new DataView(new ArrayBuffer(44 + 2 * length));
    const text = (at, word) => [...word].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
    const int = (at, n) => wav.setUint32(at, n, true);
    const short = (at, n) => wav.setInt16(at, n, true);
    text(0, 'RIFF');
    int(4, 36 + 2 * length);
    text(8, 'WAVEfmt ');
    int(16, 16);
    short(20, 1);
    short(22, 1);
    int(24, rate);
    int(28, 2 * rate);
    short(32, 2);
    short(34, 16);
    text(36, 'data');
    int(40, 2 * length);
    for (let i = 0; i < length; i++) short(44 + 2 * i, Math.round(32767 * Math.max(-1, Math.min(1, pcm[i]))));
    const bytes = new Uint8Array(wav.buffer);
    let data = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      data += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(data);
  }

  // 音高和力度曲线、候选音色选择只供本机演奏。只复制服务端所需的音符字段。
  function hitMetadata(hits, style) {
    return hits.map(({ ms, midi, level, voice }) =>
      style === 'band' ? { ms, midi, level, voice } : { ms, midi, level });
  }

  async function compose(takes, target, signal, service) {
    if (!service || takes.length !== 3 ||
        ![0, 1, 2].every(i => takes[i]?.consent === true && ['polish', 'instrument', 'band'].includes(takes[i].style))) {
      throw Error('consent');
    }
    // 缺失降噪结果、误传原声或换了片段时立即停止，绝不回退到原始录音。
    const selected = takes.map(({ clean, raw, style, hits, consent }) => {
      if (!(clean instanceof AudioBuffer) || !(raw instanceof AudioBuffer) ||
          takes.some(take => take.raw === clean) || clean.numberOfChannels !== 1 ||
          clean.sampleRate !== raw.sampleRate || clean.length !== raw.length) throw Error('input');
      return { clean, style, hits: hitMetadata(hits, style), consent };
    });
    const clips = await Promise.all(selected.map(async ({ clean, ...metadata }) =>
      ({ ...metadata, audio: await encode(clean) })));
    if (signal.aborted) throw Error('cancelled');
    // 离线重采样是异步的。发送前再次确认三人授权仍然对应同一轮片段和风格。
    if (!selected.every(({ clean, style }, i) => takes[i]?.consent === true &&
        takes[i].clean === clean && takes[i].style === style)) throw Error('consent');
    const response = await fetch('/api/compose', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Harmony-Route': service.route },
      body: JSON.stringify({ takes: clips, target }), cache: 'no-store', redirect: 'error', signal
    });
    const result = await response.json();
    if (!response.ok || !result.score) throw Error(result.error || 'invalid_score');
    return result.score;
  }

  window.HarmonyCloud = { status, compose, hitMetadata };
})();
