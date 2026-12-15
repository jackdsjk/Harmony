(() => {
  const audio = window.HarmonySound;
  const mic = window.HarmonyMic;
  const cloud = window.HarmonyCloud;
  const score = window.HarmonyScore;
  const file = document.querySelector('#file');
  const panel = document.querySelector('#panel');
  const steps = document.querySelector('#steps');
  const modal = document.querySelector('#modal');
  const feedback = document.querySelector('#feedback');
  const names = ['第一位', '第二位', '第三位'];
  const singers = names.map((_, i) => document.querySelector('#singer' + i));
  const kit = window.HarmonyKit;
  const served = /^https?:$/.test(location.protocol);
  const styles = { raw: '原声', clean: '降噪后', band: '真乐器', polish: '人声润色', instrument: '八音盒' };
  const isStyle = value => ['band', 'polish', 'instrument'].includes(value);
  const tips = {
    raw: '原声只留在本机。选一种演奏风格继续。',
    band: '正在加载实录乐器，首次需要联网…',
    clean: '降噪后用来识别和作曲。选一种演奏风格继续。',
    polish: '轻降噪，微调哼唱的音准，保留你的音色。',
    instrument: '用降噪后的声音，奏出八音盒的质感。'
  };
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${name}"/></svg>`;
  const button = (action, symbol, label, type = 'primary') =>
    `<button class="${type}" data-action="${action}">${icon(symbol)}${label}</button>`;
  const secondary = (...args) => button(...args, 'secondary');
  const heading = (title, text) => `<h1 tabindex="-1">${title}</h1><p class="description">${text}</p>`;
  const meter = () => '<div class="wave" aria-hidden="true">' + '<i></i>'.repeat(57) + '</div>';
  const player = () => `<div class="player">
    <button class="toggle" data-action="listen" aria-label="播放">${icon('play')}</button>
    <div class="timeline">${meter()}${screen === 'result' ?
      '<input type="range" aria-label="合奏播放位置" min="0" max="19.2" step="0.1" value="0">' : ''}</div><time></time></div>`;

  const takes = [];
  let person = 0, target = 0, demo = false;
  let service, local = false, request, audition, track;
  let sent = false;
  let selection, comparison;
  const online = () => service && !local && !demo;
  let screen, song, capture, previousFocus;
  let playing = false, position = 0, frame, run = 0;

  function clip(index) {
    const take = takes[index];
    if (take.style === 'band' || !isStyle(take.style)) return take[take.style];
    return take[take.style] ??= take.style === 'polish'
      ? window.HarmonyTimbre.polish(window.HarmonyRetune.correct(take.clean, take.hits))
      : window.HarmonyTimbre.instrument(take.clean);
  }

  function currentAudio() {
    if (screen === 'trim') return selection.clip;
    if (screen === 'result') return track;
    if (audition) return audition.buffer;
    return clip(screen === 'invite' ? (person === 1 ? 0 : target) : person);
  }

  function saveTake(raw) {
    // 只在录音完成或确认文件选段后处理一次。风格和乐谱始终从同一份降噪结果出发。
    const clean = window.HarmonyDenoise.clean(raw);
    const toneHits = score.analyze(clean);
    const style = served && !demo ? 'band' : 'polish';
    takes[person] = { raw, clean, style, consent: false, hits: toneHits, toneHits };
    song = null;
  }

  function renderInvite() {
    const selected = takes[2]?.confirmed && person === 2;
    const prompts = [
      ['一人一声，<br><span>凑首歌吧！</span>', served && !demo ? '说句「动次打次」，听真鼓打出你的节奏。' : '哼几个高低不同的音，让朋友的杯子唱出来。'],
      ['接上这一句！', demo ? '敲一下杯子，听它唱出刚才的旋律。' : '轻敲一下杯子，让余音响一会儿。'],
      ['你想接谁？', selected ? '点选另一位，保留第三段声音重新合奏。' : '点选一段试听，再录下你的回答。']
    ];
    const choices = person !== 2 ? '' : `<div class="choices">${[0, 1].map(id => `
      <button data-action="target" data-id="${id}" aria-pressed="${target === id}">
        ${icon('play')}${names[id]} · ${styles[takes[id].style]}
      </button>`).join('')}</div>`;
    const primary = selected ? (online() ? button('next', 'shine', '重新生成') : button('next', 'play', '再听合奏')) :
      demo ? button('record', 'play', ['用哼唱示例', '用敲杯示例', '用钥匙示例'][person]) : button('record', 'mic', '录一声');
    const extra = person === 0 ? (takes.length ? '' : secondary('demo', 'play', '用示例试玩')) :
      person === 1 ? secondary('listen', 'play', '再听第一位') :
      selected ? secondary('edit', 'back', '调整第三段') : '';
    const upload = selected ? '<button class="link" data-action="audition">试听问答</button>' : demo ? '' :
      '<button class="link" data-action="file">选取音频</button>';
    const mode = person || demo || takes.length ? '' : `<button class="mode" data-action="mode">${icon(online() ? 'shine' : 'headset')}${online() ? service.name + ' 作曲' : '本机试玩'} · ${service ? '切换' : '如何启用 AI'}</button>`;
    return mode + heading(...prompts[person]) + choices +
      `<div class="actions">${primary}<div class="extras">${extra}${upload}</div></div>`;
  }

  function renderPreview() {
    const selected = takes[person].style;
    const controls = list => list.map(([style, symbol]) =>
      `<button data-action="style" data-style="${style}" aria-pressed="${selected === style}">
       ${icon(symbol)}${styles[style]}</button>`).join('');
    const options = [['polish', 'shine'], ['instrument', 'music']];
    if (served && !demo) options.unshift(['band', 'drum']);
    return heading(['第一声有了！', '接得漂亮！', '三人到齐啦！'][person], tips[selected]) +
      `<div class="styles" role="group" aria-label="演奏风格">${controls(options)}</div>` + player() +
      `<div class="references" role="group" aria-label="录音对照"><span>对照试听</span>
        <button data-action="inspect" aria-haspopup="dialog" hidden>逐音对照</button>
        ${controls([['raw', 'mic'], ['clean', 'clean']])}</div>` +
      `<div class="actions">${person === 2 ? (online() ? button('next', 'shine', '生成合奏') : button('next', 'play', '一起听')) : button('next', 'arrow', '传给朋友')}
       <div class="extras">${secondary('discard', 'again', demo ? '再试一次' : '删除并重录')}
         <button class="link" data-action="audition">${person ? '试听问答' : '试听两小节'}</button>
       </div></div>`;
  }

  function show(next, content, focus = true, autoplay = false) {
    stop();
    if (next !== 'trim') selection = null;
    audition = null;
    track = null;
    screen = next;
    document.body.dataset.screen = next;
    document.body.dataset.person = person;
    const stage = screen === 'result' ? 3 : person;
    steps.innerHTML = ['起个头', '接一句', '选人接'].map((label, i) =>
      `<li class="${i < stage ? 'done' : ''}" ${stage === i ? 'aria-current="step"' : ''}>
         <b>${i < stage ? icon('check') : i + 1}</b>${label}</li>`).join('');
    document.querySelector('nav').hidden = !!capture;
    document.querySelector('[data-action="reset"]').hidden = !takes.some(Boolean) && next === 'invite';
    document.querySelector('#privacy').textContent = demo ? '合成示例 · 不使用麦克风或云端 AI' :
      !online() ? (sent ? '已切换本机音效 · 不再发送本轮录音' : '本机音效 · 不上传，清空或刷新即删除') :
      next === 'result' ? `${service.name} 作曲 · 本机演奏` :
      next === 'preview' ? `三人同意后才发送降噪片段给 ${service.name}` : 'AI 作曲 · 仅限成人，三人同意后发送降噪片段';
    if (screen === 'invite') content = renderInvite();
    if (screen === 'preview') content = renderPreview();
    if (screen === 'result') {
      if (!online()) song = score.local(takes, target);
      track = song.mix;
      const tracks = `<div class="tracks" role="group" aria-label="声部对照">
          <button data-action="mix" aria-pressed="true">合奏</button>
          ${names.map((name, i) => `<div class="part">
            <button data-action="solo" data-id="${i}" aria-pressed="false" aria-label="独听${name}">${name}</button>
            <button data-action="mute" data-id="${i}" aria-pressed="false" aria-label="静音${name}">静音</button>
          </div>`).join('')}
        </div>`;
      content = heading('三声合拍！', `第三位回应了${names[target]} · 19.2 秒合奏`) +
        `<div class="now"><span class="playing-part"></span>${online() ? '<button data-action="compare">A/B 盲听</button>' : ''}
          <button data-action="blind" aria-pressed="false">隐藏提示</button></div>` + player() + tracks +
        `<div class="actions">${button('restart', 'again', '再玩一轮')}<div class="extras">${secondary('change', 'back', '换个人接')}
          <button class="link" data-action="restyle">换个风格</button></div></div>`;
    }
    panel.innerHTML = content;
    if (next === 'preview') {
      panel.querySelector('.description').setAttribute('aria-live', 'polite');
      selectStyle(takes[person].style, autoplay);
    }
    if (next === 'result') {
      paintPlayer(0);
      drawWave(track);
      const seek = panel.querySelector('.timeline input');
      let resume = false;
      seek.oninput = () => {
        const to = seek.valueAsNumber;
        resume ||= playing;
        stop();
        position = to;
        paintPlayer(position);
        playbackButtons();
      };
      seek.onchange = () => {
        if (resume && position < track.duration) listen();
        resume = false;
      };
    } else delete document.body.dataset.blind;
    if (focus) panel.querySelector('h1').focus({ preventScroll: true });
  }

  // 原声和降噪后仅供对照。选定演奏风格后才能继续。
  function previewTip(take) {
    if (take.style !== 'band') return tips[take.style];
    const pitch = n => ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][n % 12] + (Math.floor(n / 12) - 1);
    const events = take.events;
    if (events.length > 1 && events.every(e => e.voice === 'kick' && e.profile.hz)) {
      return '底鼓 · ' + events.map(e => Math.round(e.profile.hz)).join(' → ') + ' Hz';
    }
    const same = events.every(e => e.voice === events[0].voice && e.midi);
    const label = same ? kit.names[events[0].voice] + ' ' + events.map(e => pitch(e.midi)).join(' · ') :
      events.map(e => kit.names[e.voice]).join(' · ');
    return '本机识别 · ' + label;
  }

  function selectStyle(style, autoplay = true) {
    const take = takes[person];
    stop();
    audition = null;
    take.style = style;
    if (autoplay) {
      take.confirmed = false;
      take.consent = false;
    }
    song = null;
    panel.querySelectorAll('[data-style]').forEach(b => b.setAttribute('aria-pressed', b.dataset.style === style));
    if (style === 'band') {
      take.events ??= window.HarmonyRecognize.analyze(take.clean, take.toneHits);
      take.hits = cloud.hitMetadata(take.events, style);
      if (!kit.ready()) {
        previewControls();
        panel.querySelector('.description').textContent = tips.band;
        panel.querySelector('time').textContent = '加载中';
        drawWave(null);
        playbackButtons();
        return loadKit(run, autoplay);
      }
      take.band ??= kit.preview(take.clean.sampleRate, take.events);
    } else take.hits = take.toneHits;
    if (autoplay && person === 1 && isStyle(style) && take.hits.length === 1 && takes[0]?.confirmed) {
      const pair = score.audition(takes, target, person);
      if (pair.melody) audition = pair;
    }
    previewControls();
    const description = panel.querySelector('.description');
    if (audition?.melody) description.textContent = relayTip();
    else if (person === 1 && isStyle(style) && style !== 'band') {
      const melody = new Set(takes[0].hits.map(h => h.midi).filter(Boolean)).size >= 2;
      description.textContent = melody ? '这次接节奏。想接旋律，试试只敲一下，留些余响。' :
        '第一段的音高变化不明显，试试接节奏。';
    } else description.textContent = previewTip(take);
    drawWave(currentAudio());
    paintPlayer(0);
    playbackButtons();
    if (autoplay && !document.hidden && !modal.open) listen();
  }

  // 异步下载只持有序号。撤回或切换风格后，迟到的音源不能重新播放旧片段。
  async function loadKit(ticket, autoplay) {
    try {
      await kit.load();
    } catch {
      if (ticket === run) {
        panel.querySelector('.description').textContent = '音源加载失败，点「真乐器」重试或换个风格。';
        panel.querySelector('time').textContent = '未加载';
      }
      return;
    }
    if (ticket === run) selectStyle('band', autoplay);
  }

  function relayTip() {
    if (takes[person].style === 'band') return '本机试听 · 马林巴接住了第一位的旋律';
    return demo ? '本机试听 · 先听哼唱，再听杯子唱' : '本机试听 · 第一位的旋律，你的音色';
  }

  function previewControls() {
    const style = takes[person].style;
    const unavailable = style === 'band' && !takes[person].band;
    const inspectable = style === 'band' && !unavailable;
    panel.querySelector('.references span').hidden = inspectable;
    panel.querySelector('[data-action="inspect"]').hidden = !inspectable;
    panel.querySelector('[data-action="listen"]').disabled = unavailable;
    for (const button of panel.querySelectorAll('[data-action="next"],[data-action="audition"]')) {
      button.disabled = unavailable || !isStyle(style);
    }
    if (person === 1) {
      const relay = !!audition?.melody;
      panel.querySelector('h1').textContent = relay ? (demo ? '杯子唱起来了！' : '接住旋律了！') : '接得漂亮！';
      panel.querySelector('.player').classList.toggle('relay', relay);
      panel.querySelector('[data-action="audition"]').textContent = relay ? '单听第二位' : '听两人接力';
    }
  }

  function auditionPair() {
    stop();
    const description = panel.querySelector('.description');
    if (audition?.melody) {
      audition = null;
      description.textContent = previewTip(takes[person]);
      previewControls();
      return listen();
    }
    audition = score.audition(takes, target, person);
    if (screen === 'preview') previewControls();
    const labels = ['听听你的两小节', '这次跟着第一位的节奏接', `第三位回应${names[target]}`];
    description.textContent = audition.melody ? relayTip() : '本机试听 · ' + labels[person];
    listen();
  }

  function paintPlayer(t) {
    let active = screen === 'invite' ? (person === 1 ? 0 : target) : person;
    if (audition) active = t < 2.4 ? (person === 2 ? target : 0) : person;
    if (screen === 'result') {
      const bar = Math.floor(t / 2.4);
      active = [0, 1, 2, t < 8.4 ? 0 : 1, target, 2, 3, t < 18.6 ? -1 : 3][bar];
      const caption = panel.querySelector('.playing-part');
      const label = song.melody && bar === 3 ? (active === 0 ? '第一位 · 起句' : '第二位 · 复奏旋律') :
        active === -1 ? '留白' : active === 3 || active === undefined ? '三人合奏' :
        `${names[active]} · ${bar === 5 ? '回应' : styles[takes[active].style]}`;
      if (caption.textContent !== label) caption.textContent = label;
    }
    for (const [i, singer] of singers.entries()) {
      const audible = screen !== 'result' || (song.solo == null || song.solo === i) && song.muted !== i;
      singer.classList.toggle('live', playing && audible && (active === 3 || singer.id === 'singer' + active));
    }
    const widget = panel.querySelector('.player');
    if (!widget) return;
    const length = currentAudio()?.duration ?? 3;
    widget.style.setProperty('--filled', (100 * t / length) + '%');
    const seek = widget.querySelector('input');
    if (seek) {
      if (Math.abs(seek.valueAsNumber - t) >= .05) seek.value = t.toFixed(1);
      const value = `${seek.value} 秒`;
      if (seek.getAttribute('aria-valuetext') !== value) seek.setAttribute('aria-valuetext', value);
    }
    const label = Math.max(0, length - t).toFixed(1) + ' 秒';
    const time = widget.querySelector('time');
    if (time.textContent !== label) time.textContent = label;
  }

  function playbackButtons() {
    document.querySelector('.art').classList.toggle('sounding', playing);
    for (const b of panel.querySelectorAll('[data-action="listen"],[data-action="target"]')) {
      const choice = b.dataset.id !== undefined;
      const active = !choice || Number(b.dataset.id) === target;
      if (choice) b.setAttribute('aria-pressed', active);
      b.querySelector('use').setAttribute('href', playing && active && !(choice && audition) ? '#pause' : '#play');
      const label = playing && active && !(choice && audition) ? '暂停' : position && active ? '继续播放' : '播放';
      const name = screen === 'trim' ? '选中片段' : screen === 'preview' ? styles[takes[person].style] :
        screen === 'result' ? '合奏' : names[Number(b.dataset.id || 0)];
      b.setAttribute('aria-label', label + (audition && !choice ? '两小节预览' : name));
    }
  }

  function drawWave(buffer) {
    const bars = panel.querySelectorAll('.player i');
    if (!bars.length) return;
    const peaks = buffer ? audio.peaks(bars.length, buffer) : [];
    const max = Math.max(.001, ...peaks);
    bars.forEach((bar, i) => bar.style.height = (6 + 90 * Math.sqrt((peaks[i] || 0) / max)) + '%');
  }

  function stop(pause = false) {
    run++;
    cancelAnimationFrame(frame);
    audio.stop();
    position = pause ? audio.time() : 0;
    if (playing) {
      playing = false;
      paintPlayer(position);
      playbackButtons();
    }
    feedback.textContent = '';
  }

  async function listen() {
    if (playing) return stop(true);
    const offset = position;
    stop();
    const ticket = run;
    playing = true;
    playbackButtons();
    const buffer = currentAudio();
    try {
      await audio.play(buffer, offset);
      if (ticket !== run) return;
      drawWave(buffer);
    } catch {
      if (ticket === run) {
        stop();
        feedback.textContent = '暂时无法播放，请检查声音设置后重试。';
      }
      return;
    }
    function tick() {
      if (ticket !== run) return;
      const t = audio.time();
      if (t >= buffer.duration) return stop();
      paintPlayer(t);
      frame = requestAnimationFrame(tick);
    }
    tick();
  }

  const failures = {
    NotAllowedError: '请在浏览器设置里允许麦克风，或先用示例。',
    NotFoundError: '没有找到麦克风，请检查输入设备。',
    NotReadableError: '麦克风被占用或已断开，请连接后重试。',
    Insecure: '请用 HTTPS 或本机 localhost 打开录音。',
    Unsupported: '浏览器不支持录音，请换 Safari 或 Chrome。',
    TooShort: '声音太短，试着再多录一会儿。',
    FileSize: '请选取 8 MB 以内的音频文件。',
    EncodingError: '无法读取该文件，请试试 WAV 或 MP3。',
    SilentInput: '没听清，靠近麦克风再试一次。',
    TooLoud: '声音太响了，离麦克风远一点再试。'
  };

  function cancelCapture() {
    if (!capture) return;
    capture.abort();
    capture = null;
    show('invite');
  }

  function beginMeter(analyser, finish) {
    show('recording', heading('正在录音', '现在就出声吧，满 3 秒自动停止。') +
      `<div class="meter">${meter()}<time>3.0 秒</time></div>
       <div class="actions">${button('finish', 'finish', '停止录音')}${secondary('cancel', 'close', '取消')}</div>`);
    panel.querySelector('[data-action="finish"]').onclick = finish;
    const bars = panel.querySelectorAll('.meter i');
    const data = new Float32Array(analyser.fftSize);
    const clock = panel.querySelector('time');
    const start = performance.now();
    function draw() {
      analyser.getFloatTimeDomainData(data);
      const n = Math.floor(data.length / bars.length);
      bars.forEach((bar, i) => {
        let peak = 0;
        for (let j = i * n; j < (i + 1) * n; j++) peak = Math.max(peak, Math.abs(data[j]));
        bar.style.height = Math.min(100, 7 + 120 * Math.sqrt(peak)) + '%';
      });
      clock.textContent = Math.max(0, mic.limit - (performance.now() - start) / 1000).toFixed(1) + ' 秒';
      frame = requestAnimationFrame(draw);
    }
    draw();
  }

  async function record(useExample = false, upload) {
    if (capture) return;
    const session = new AbortController();
    capture = session;
    const intro = upload ? ['读取音频', '在本机选出你想用的声音。'] :
      useExample ? ['准备示例中', '即将试听合成声音。'] : ['等待麦克风', '允许后开始录音，最多 3 秒。'];
    show('waiting', heading(...intro) +
      `<div class="actions">${secondary('cancel', 'close', '取消')}</div>`);
    const { signal } = session;
    const timeout = setTimeout(() => {
      if (session === capture) {
        cancelCapture();
        feedback.textContent = '录音已超时，请重新尝试。';
      }
    }, 30000);
    try {
      const context = await audio.ready();
      if (signal.aborted) return;
      if (upload && upload.size > 8 * 1024 * 1024) throw new DOMException('FileSize', 'FileSize');
      const decoded = upload && await context.decodeAudioData(await upload.arrayBuffer());
      if (signal.aborted) return;
      if (decoded && decoded.duration > mic.limit) {
        capture = null;
        return trim(context, decoded);
      }
      const raw = upload ? mic.checkTake(context, decoded) :
        useExample ? audio.example(person) :
        await mic.record(context, signal, beginMeter, () => {
          show('waiting', heading('正在处理', '已关闭麦克风，准备试听。') +
            `<div class="actions">${secondary('cancel', 'close', '取消')}</div>`);
        });
      if (signal.aborted) return;
      capture = null;
      if (person === 0) demo = useExample;
      saveTake(raw);
      show('preview', '', true, true);
    } catch (e) {
      if (signal.aborted) return;
      capture = null;
      show('error', heading('再试一次吧', failures[e.name] || '没能读到录音，请重新尝试。') +
        `<div class="actions">${upload ? button('file', 'music', '重新选取') : button('record', 'mic', '重新录制')}
        ${person === 0 && !takes.length && !upload ? secondary('demo', 'play', '用示例试玩') : secondary('cancel', 'back', '返回')}</div>`);
    } finally {
      clearTimeout(timeout);
    }
  }

  function trim(context, decoded) {
    selection = {};
    const end = Math.ceil((decoded.duration - mic.limit) * 20) / 20;
    show('trim', heading('选出你的 3 秒', '拖动起点，听听这一段。') +
      `<div class="trim">
        <label for="clip-start">起点 <output for="clip-start"></output></label>
        <input id="clip-start" type="range" min="0" step="0.05" max="${end}" value="0">
      </div>` + player() +
      `<div class="actions">${button('use-clip', 'check', '用这一段')}${secondary('cancel', 'back', '返回')}</div>`);
    const slider = panel.querySelector('#clip-start');
    function update() {
      stop();
      const from = Math.min(slider.valueAsNumber, decoded.duration - mic.limit);
      const label = `${from.toFixed(2)} – ${(from + mic.limit).toFixed(2)} 秒`;
      panel.querySelector('output').textContent = label;
      slider.setAttribute('aria-valuetext', label);
      try {
        selection.clip = mic.checkTake(context, decoded, from);
        panel.querySelector('.description').textContent = '拖动起点，听听这一段。';
      } catch (error) {
        selection.clip = null;
        panel.querySelector('.description').textContent = error.name === 'TooLoud' ?
          '这段音量过大，换个位置试试。' : '这段太安静了，换个位置试试。';
      }
      for (const b of panel.querySelectorAll('[data-action="listen"], [data-action="use-clip"]')) {
        b.disabled = !selection.clip;
      }
      paintPlayer(0);
      drawWave(selection.clip);
    }
    slider.oninput = update;
    update();
  }

  function reset() {
    endComparison();
    request?.abort();
    request = null;
    capture?.abort();
    capture = null;
    stop();
    song = null;
    takes.length = 0;
    person = target = 0;
    demo = false;
    sent = false;
    file.value = '';
    if (modal.open) modal.close();
    show('invite');
  }

  function dialog(title, content) {
    if (playing) stop(true);
    previousFocus = document.activeElement;
    modal.innerHTML = `
      <button class="icon-btn dismiss" data-action="dismiss" aria-label="关闭" autofocus>${icon('close')}</button>
      <h2 id="modal-title">${title}</h2>${content}`;
    modal.showModal();
  }

  function selectMode() {
    if (!service) {
      dialog('启用 AI 作曲', `<p>本机版可以先录音、试音和接力。云端服务尚未连接。</p>
        <p>在项目根目录的 <code>.env</code> 填写 <code>ASTRA_BASE_URL</code> 和 <code>ASTRA_API_KEY</code>。中转需支持 Responses 音频输入和结构化输出。</p>
        <p>用 <code>rtk python3 tools/server.py</code> 启动或重启服务，再打开服务显示的网址。</p>
        ${button('dismiss', 'check', '先在本机玩')}`);
      return;
    }
    dialog('创作模式', `<p>${service.name} 听取三段本机降噪后的录音并写谱，网页按谱演奏。仅供成年人使用，每人试听后单独确认。</p>
      <p>接收录音的服务为 <code>${service.host}</code>。</p>
      <p>本机试玩使用本机音效和固定编排，录音不会离开设备。示例也只在本机播放。</p>
      ${button('online', 'shine', service.name + ' 作曲')}${secondary('local', 'headset', '只在本机玩')}`);
  }

  function privacyNotice() {
    if (service.provider === 'gemini') {
      return `<p>Google 为安全审查保留数据 55 天。免费服务可能用于改进模型及人工审核。</p>
        <p><a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noopener noreferrer">服务条款</a> · <a href="https://ai.google.dev/gemini-api/docs/usage-policies" target="_blank" rel="noopener noreferrer">数据保留</a> · <a href="https://support.google.com/policies/troubleshooter/7575787" target="_blank" rel="noopener noreferrer">向 Google 申请移除</a></p>`;
    }
    if (service.host !== 'api.openai.com' && service.host !== 'api.openai.com:443') {
      return '<p>这是第三方中转。中转和上游都可能保留录音，期限及删除方式取决于各自政策。请先核实，不确定可选本机试玩。</p>';
    }
    return `<p>本次请求关闭响应存储。OpenAI 默认可能保留安全监控日志最多 30 天，特殊情况除外。
      <a href="https://developers.openai.com/api/docs/guides/your-data" target="_blank" rel="noopener noreferrer">数据政策</a></p>`;
  }

  function askConsent() {
    const take = takes[person];
    dialog(`${names[person]}的录音`, `
      <p class="take-info">${take.clean.duration.toFixed(1)} 秒 · ${styles[take.style]}</p>
      <p>三人都同意后，Harmony 会将三段本机轻度降噪后的声音、音高、节奏、乐器初判、风格和接话选择发送至 <code>${service.host}</code>，由 ${service.name} 谱曲。${take.style === 'band' ? '模型会听录音，参考本机识别结果为每一拍选乐器。' : ''}原声仅在本机对照。每次重新生成都会再次发送，可能产生费用。</p>
      ${privacyNotice()}
      <p>请勿提交个人信息或敏感内容。清空仅删除本机副本，已发送的请求无法撤回。</p>
      ${button('consent', 'check', person === 2 ? '已满 18 岁，同意并生成' : '已满 18 岁，同意并继续')}
      ${secondary('local', 'headset', '本轮只在本机玩')}`);
  }

  function help() {
    dialog('三个人，一部手机', `
        <ol>
          <li><b>1</b><div>录下你的节奏或旋律<p>录音或从文件选取最多 3 秒。试试「动次打次」，让底鼓、闭镲和军鼓演奏。也可以哼几声，让钢琴来弹。</p></div></li>
          <li><b>2</b><div>让杯子唱出来<p>第二位轻敲一下杯子。听到清晰的旋律和余响时，杯声会接着唱。敲多下就跟着节奏接。可以换风格或听原声对照。</p></div></li>
          <li><b>3</b><div>选个人回应<p>第三位选好要接的人再录一段。合奏时先听三段独奏，再听两人的问答。</p></div></li>
        </ol>
        <p>${served ? '自己录音默认用「真乐器」，首次联网加载实录音源，不上传录音。点「逐音对照」可以单独听每一声，换个音色。' : '用本机服务打开网页可使用「真乐器」。'}真乐器按识别出的音符演奏，听不到原声。人声润色和八音盒会用到处理后的录音。</p>
        <p>${online() ? '所有人同意后，' + service.name + ' 会根据录音作曲。' : '当前只用本机音效和固定编排。'}合奏时点名字独听，点「静音」做对照。右上角可撤回一段或清空本轮。</p>
        ${button('dismiss', 'check', '知道了')}`);
  }

  const errors = {
    unconfigured: '请检查服务端密钥，重启服务后刷新网页。',
    changed: '作曲服务已重启或变更。请刷新页面，重新录制并确认接收方。',
    unsupported: '请检查模型 ID 和中转地址，确认支持 Responses 音频输入与结构化输出。',
    auth: '模型未授权，请检查服务端密钥和模型权限。',
    unusable: '有一段声音无法辨认，请重录后再试。',
    consent: '三位都需要确认本轮录音许可。',
    timeout: '等得有点久，录音还在，可以再试一次。',
    busy: '上次生成还在结束，请稍等片刻再试。',
    rate_limit: '模型请求过多或额度不足，请稍后重试。',
    invalid_score: '这次的乐谱不完整，请重新生成。',
    input: '录音格式无法读取，请检查片段再试。'
  };

  async function generate() {
    if (request) return;
    const session = new AbortController();
    request = session;
    sent = true;
    song = null;
    show('generating', heading('正在谱曲…', `${service.name} 在听三段声音，第三位将回应${names[target]}。`) +
      `<div class="actions">${secondary('cancel', 'close', '停止等待')}</div>`);
    const timer = setTimeout(() => session.abort(), 45000);
    try {
      const composition = await cloud.compose(takes, target, session.signal, service);
      if (session !== request) return;
      if (session.signal.aborted) throw Error('timeout');
      song = score.render(takes, target, composition);
      show('result');
      if (!document.hidden && !modal.open) listen();
      else paintPlayer(0);
    } catch (error) {
      if (request !== session) return;
      const message = session.signal.aborted ? errors.timeout : errors[error.message];
      const stale = ['changed', 'unconfigured'].includes(error.message);
      const options = stale ? button('refresh', 'again', '清空并刷新') :
        button('retry', 'again', '重新生成') + secondary('edit', 'back', '调整第三段');
      show('failed', heading('这次没生成', message || '暂时连不上作曲服务，录音还在本机。') +
        `<div class="actions">${options}</div>`);
    } finally {
      clearTimeout(timer);
      if (session === request) request = null;
    }
  }

  function nextParticipant() {
    // 换风格时也能撤回其他人的录音。先处理尚未确认的声部，再补录缺席者。
    person = [0, 1, 2].find(i => !takes[i]?.confirmed) ?? 2;
    show(takes[person] && !takes[person].confirmed ? 'preview' : 'invite');
  }

  function advance() {
    if (!isStyle(takes[person]?.style) || (takes[person].style === 'band' && !takes[person].band)) return;
    stop();
    if (online() && !takes[person].consent) return askConsent();
    takes[person].confirmed = true;
    if (person < 2) {
      nextParticipant();
    } else if (online()) {
      generate();
    } else {
      show('result');
      listen();
    }
  }

  function hearPart(control) {
    const resume = playing;
    if (resume) stop(true);
    const { action, id } = control.dataset;
    const toggle = control.getAttribute('aria-pressed') !== 'true';
    song.solo = action === 'solo' && toggle ? Number(id) : null;
    song.muted = action === 'mute' && toggle ? Number(id) : null;
    track = song.solo != null ? song.stems[song.solo] :
      song.muted != null ? song.mixWithout(song.muted) : song.mix;
    for (const b of panel.querySelectorAll('.tracks button')) {
      const active = track === song.mix ? b.dataset.action === 'mix' : b === control;
      b.setAttribute('aria-pressed', active);
      if (b.dataset.action === 'mute') b.textContent = active ? '恢复' : '静音';
    }
    const voice = takes[id]?.style === 'band' ? song.voices[id].map(v => kit.names[v]).join('、') : styles[takes[id]?.style];
    panel.querySelector('.description').textContent = song.solo != null ?
      `独听${names[id]} · ${voice}` : song.muted != null ?
        `${names[id]}已静音 · 其余声部继续` : `第三位回应了${names[target]} · 19.2 秒合奏`;
    if (resume) listen();
    else {
      drawWave(track);
      paintPlayer(position);
    }
  }

  function sampleButtons(labels) {
    return `<div class="choices samples">${labels.map((label, id) =>
      `<button data-action="sample" data-id="${id}" aria-pressed="false">${icon('play')}${label}</button>`).join('')}
    </div>`;
  }

  function inspect() {
    const { events } = takes[person];
    dialog('逐音对照', `
      <div class="hit-list" role="group" aria-label="选择一声">${events.map(({ voice }, id) =>
        `<button data-action="hit" data-id="${id}">${id + 1} ${kit.names[voice]}</button>`).join('')}</div>
      <p class="hit-info" role="status"></p>
      ${sampleButtons(['听原声', '听乐器'])}
      <p class="match-info"></p>
      <div class="variants" role="group" aria-label="切换这一声的音色"></div>
      <p>点选试听，同一乐器沿用所选音色。</p>`);
    selectHit(0);
  }

  function selectHit(index) {
    stopSample();
    const { raw, events } = takes[person];
    const event = events[index];
    const { ms, profile, voice } = event;
    // 只在对照时裁出这一声的原始录音。乐器重演只读分析结果。
    const rate = raw.sampleRate;
    const start = Math.max(0, Math.round(rate * (ms / 1000 - .008)));
    const end = Math.min(raw.duration, ms / 1000 + profile.duration, (events[index + 1]?.ms ?? Infinity) / 1000);
    const original = new AudioBuffer({ numberOfChannels: 1, sampleRate: rate,
      length: Math.max(1, Math.round(rate * end) - start) });
    original.copyToChannel(raw.getChannelData(0).subarray(start, start + original.length), 0);
    comparison = { hit: index, tracks: [original, kit.preview(rate, [event])], active: null };
    for (const b of modal.querySelectorAll('[data-action="hit"]')) {
      b.setAttribute('aria-pressed', Number(b.dataset.id) === index);
    }
    const hz = profile.hz && voice !== 'hat' && voice !== 'snare' ? ` · 约 ${Math.round(profile.hz)} Hz` : '';
    modal.querySelector('.hit-info').textContent =
      `第 ${index + 1} 声 · ${Math.round(profile.duration * 1000)} 毫秒${hz}`;
    const options = kit.options(event);
    const name = id => kit.names[voice] + ' ' + (id + 1);
    modal.querySelector('.match-info').textContent = `按相似度排列 · 推荐${name(options[0].id)}`;
    modal.querySelector('.variants').innerHTML =
      '<button data-action="variant" data-id="auto">自动匹配</button>' +
      options.map(({ id }) => `<button data-action="variant" data-id="${id}">${name(id)}</button>`).join('');
    markVariant(event);
  }

  function markVariant(event) {
    for (const b of modal.querySelectorAll('[data-action="variant"]')) {
      b.setAttribute('aria-pressed', b.dataset.id === String(event.choice ?? 'auto'));
    }
  }

  function chooseVariant(id) {
    stopSample();
    const take = takes[person];
    const event = take.events[comparison.hit];
    if (id === 'auto') delete event.choice;
    else event.choice = Number(id);
    markVariant(event);
    take.band = null;
    take.confirmed = take.consent = false;
    selectStyle('band', false);
    comparison.tracks[1] = kit.preview(take.clean.sampleRate, [event]);
    sample(modal.querySelector('[data-action="sample"][data-id="1"]'));
  }

  function compare() {
    dialog('哪一版更好听？', `
      <p>用同一组录音做了两版。播放顺序随机，听完选出你喜欢的一版。</p>
      ${sampleButtons(['听 A', '听 B'])}
      <div class="remove votes">${['喜欢 A','喜欢 B','差不多'].map((label, id) =>
        `<button data-action="vote" data-id="${id}" disabled>${label}</button>`).join('')}</div>
      <p class="verdict" role="status" hidden></p>
      <p>对比只在本机进行，选择不会保存。</p>`);
    const tracks = audio.balance(song.mix, score.local(takes, target).mix);
    const ai = Math.random() < .5 ? 0 : 1;
    comparison = { tracks: ai ? tracks.reverse() : tracks, ai, heard: new Set(), active: null };
  }

  function stopSample() {
    if (!comparison) return;
    audio.stop();
    cancelAnimationFrame(comparison.frame);
    comparison.active = null;
    for (const b of modal.querySelectorAll('[data-action="sample"]')) {
      b.setAttribute('aria-pressed', false);
      b.querySelector('use').setAttribute('href', '#play');
    }
  }

  function endComparison() {
    stopSample();
    if (comparison?.hit != null) modal.replaceChildren();
    comparison = null;
  }

  async function sample(b) {
    const pair = comparison;
    const id = Number(b.dataset.id);
    const wasPlaying = pair.active === id;
    stopSample();
    if (wasPlaying) return;
    pair.active = id;
    b.setAttribute('aria-pressed', true);
    b.querySelector('use').setAttribute('href', '#pause');
    try {
      await audio.play(pair.tracks[id]);
    } catch {
      if (comparison === pair) {
        stopSample();
        modal.querySelector('p').textContent = '播放失败，请重试。';
      }
      return;
    }
    if (comparison !== pair || pair.active !== id) return;
    pair.heard?.add(id);
    if (pair.heard?.size === 2 && modal.querySelector('.verdict').hidden) {
      modal.querySelectorAll('[data-action="vote"]').forEach(button => button.disabled = false);
    }
    function tick() {
      if (comparison !== pair || pair.active !== id) return;
      if (audio.time() >= pair.tracks[id].duration) return stopSample();
      pair.frame = requestAnimationFrame(tick);
    }
    tick();
  }

  function vote(id) {
    stopSample();
    const verdict = modal.querySelector('.verdict');
    const pick = id === 2 ? '两版差不多' : `你喜欢 ${id ? 'B' : 'A'} 版`;
    verdict.hidden = false;
    verdict.textContent = `${pick}。${comparison.ai ? 'B' : 'A'} 是 AI 作曲，${comparison.ai ? 'A' : 'B'} 是本机编排。`;
    modal.querySelectorAll('[data-action="vote"]').forEach(b => b.disabled = true);
  }

  function removeTake(id) {
    stop();
    request?.abort();
    request = null;
    if (modal.open) modal.close();
    delete takes[id];
    while (takes.length && !takes.at(-1)) takes.pop();
    song = null;
    if (!takes.length) demo = false;
    nextParticipant();
  }

  file.addEventListener('change', () => {
    const upload = file.files[0];
    file.value = '';
    if (upload && (screen === 'invite' || screen === 'error')) record(false, upload);
  });

  document.addEventListener('click', event => {
    const b = event.target.closest('button[data-action]');
    if (!b) return;
    switch (b.dataset.action) {
      case 'file': stop(); file.click(); break;
      case 'use-clip':
        stop();
        try {
          saveTake(selection.clip);
        } catch (error) {
          panel.querySelector('.description').textContent = failures[error.name] || '这段声音处理失败，换个位置试试。';
          break;
        }
        show('preview', '', true, true);
        break;
      case 'compare': compare(); break;
      case 'inspect': inspect(); break;
      case 'hit': selectHit(Number(b.dataset.id)); break;
      case 'variant': chooseVariant(b.dataset.id); break;
      case 'sample': sample(b); break;
      case 'vote': vote(Number(b.dataset.id)); break;
      case 'mode': selectMode(); break;
      case 'online':
      case 'local':
        modal.close();
        local = b.dataset.action === 'local';
        if (screen === 'preview') advance();
        else show('invite');
        break;
      case 'demo': record(true); break;
      case 'record': record(demo); break;
      case 'cancel':
        if (request) {
          request.abort();
          request = null;
          show('preview');
          paintPlayer(0);
        } else if (capture) cancelCapture();
        else show('invite');
        break;
      case 'blind': {
        const hide = b.getAttribute('aria-pressed') !== 'true';
        b.setAttribute('aria-pressed', hide);
        b.textContent = hide ? '显示提示' : '隐藏提示';
        document.body.dataset.blind = hide;
        break;
      }
      case 'style': selectStyle(b.dataset.style); break;
      case 'next': advance(); break;
      case 'consent':
        modal.close();
        takes[person].consent = true;
        advance();
        break;
      case 'retry': generate(); break;
      case 'refresh': reset(); location.reload(); break;
      case 'audition': auditionPair(); break;
      case 'mix':
      case 'solo':
      case 'mute': hearPart(b); break;
      case 'discard': removeTake(person); break;
      case 'remove': removeTake(Number(b.dataset.id)); break;
      case 'change': show('invite'); song = null; break;
      case 'restyle':
        dialog('换谁的风格？', `<p>保留三段录音。请把设备交给本人，重新选好风格再生成。</p>
          <div class="remove">${names.map((name, i) => `<button data-action="edit" data-id="${i}">${name}</button>`).join('')}</div>`);
        break;
      case 'edit':
        stop();
        if (modal.open) modal.close();
        person = Number(b.dataset.id ?? 2);
        show('preview', '', true, true);
        break;
      case 'target': {
        const id = Number(b.dataset.id);
        if (audition) {
          stop();
          audition = null;
          panel.querySelector('.description').textContent = '点选另一位，保留第三段声音重新合奏。';
        }
        if (id !== target) {
          stop();
          target = id;
          song = null;
        }
        listen();
        break;
      }
      case 'listen': listen(); break;
      case 'reset':
        dialog('管理本轮声音', `<p>撤回一段会删除相关预览和合奏，保留其余录音。${sent ? '已经发出的云端请求无法撤回。' : ''}</p>
          <div class="remove">${takes.map((t, i) => `<button data-action="remove" data-id="${i}">撤回${names[i]}</button>`).join('')}</div>
          ${button('restart', 'again', '清空并重来')}`);
        break;
      case 'help': help(); break;
      case 'dismiss': endComparison(); modal.close(); break;
      case 'restart': reset(); break;
    }
  });
  modal.addEventListener('cancel', stopSample);
  modal.addEventListener('close', () => {
    if (!modal.open) endComparison();
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    previousFocus = null;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopSample();
      if (capture) cancelCapture();
      else if (playing) stop(true);
    }
  });
  window.addEventListener('pagehide', reset);
  cloud.status().then(current => {
    service = current;
    show('invite', '', false);
  });
})();
