(() => {
  const audio = window.HarmonySound;
  const mic = window.HarmonyMic;
  const score = window.HarmonyScore;
  const file = document.querySelector('#file');
  const panel = document.querySelector('#panel');
  const steps = document.querySelector('#steps');
  const modal = document.querySelector('#modal');
  const feedback = document.querySelector('#feedback');
  const names = ['第一位', '第二位', '第三位'];
  const singers = names.map((_, i) => document.querySelector('#singer' + i));
  // GitHub Pages 仅提供浏览器本机编排。
  const sampleOnly = !window.isSecureContext;
  const styles = { raw: '原声', clean: '降噪后', polish: '人声润色', instrument: '八音盒' };
  const isStyle = value => ['polish', 'instrument'].includes(value);
  const tips = {
    raw: '原声只留在本机。选一种演奏风格继续。',
    clean: '听听降噪后的声音。选一种演奏风格继续。',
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
  let audition, track;
  let selection;
  let screen, song, capture, previousFocus;
  let playing = false, position = 0, frame, run = 0;

  function clip(index) {
    const take = takes[index];
    if (!isStyle(take.style)) return take[take.style];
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
    const style = 'polish';
    takes[person] = { raw, clean, style, hits: toneHits, toneHits };
    song = null;
  }

  function renderInvite() {
    const selected = takes[2]?.confirmed && person === 2;
    const prompts = [
      ['一人一声，<br><span>凑首歌吧！</span>', sampleOnly ? '听杯子唱出哼唱的旋律。一个人就能玩完。' : '哼一段旋律，让杯子唱出来。一个人也能用示例玩完。'],
      ['接上这一句！', demo ? '敲一下杯子，听它唱出刚才的旋律。' : '轻敲一下杯子，让余音响一会儿。'],
      ['你想接谁？', selected ? '点选另一位，保留第三段声音重新合奏。' : demo ? '选一位，用钥匙声来回应。' : '点选一段试听，再录下你的回答。']
    ];
    const choices = person !== 2 ? '' : `<div class="choices">${[0, 1].map(id => `
      <button data-action="target" data-id="${id}" aria-pressed="${target === id}">
        ${icon('play')}${names[id]} · ${styles[takes[id].style]}
      </button>`).join('')}</div>`;
    const primary = sampleOnly && !demo ? button('demo', 'play', '用示例试玩') : selected ? button('next', 'play', '再听合奏') :
      demo ? button('record', 'play', ['用哼唱示例', '用敲杯示例', '用钥匙示例'][person]) : button('record', 'mic', '录一声');
    const extra = sampleOnly && !demo ? '' : person === 0 ? (takes.length || demo ? '' : secondary('demo', 'play', '用示例试玩')) :
      person === 1 ? secondary('listen', 'play', '再听第一位') :
      selected ? secondary('edit', 'back', '调整第三段') : '';
    const upload = sampleOnly && !demo ? '' : selected ? '<button class="link" data-action="audition">试听问答</button>' : demo ? '' :
      '<button class="link" data-action="file">选取音频</button>';
    return heading(...prompts[person]) + choices +
      `<div class="actions">${primary}<div class="extras">${extra}${upload}</div></div>`;
  }

  function renderPreview() {
    const selected = takes[person].style;
    const controls = list => list.map(([style, symbol]) =>
      `<button data-action="style" data-style="${style}" aria-pressed="${selected === style}">
       ${icon(symbol)}${styles[style]}</button>`).join('');
    const options = [['polish', 'shine'], ['instrument', 'music']];
    return heading(['第一声有了！', '接得漂亮！', '三人到齐啦！'][person], tips[selected]) +
      `<div class="styles" role="group" aria-label="演奏风格">${controls(options)}</div>` + player() +
      `<div class="references" role="group" aria-label="录音对照"><span>对照试听</span>
        ${controls([['raw', 'mic'], ['clean', 'clean']])}</div>` +
      `<div class="actions">${person === 2 ? button('next', 'play', '一起听') : button('next', 'arrow', '传给朋友')}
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
      sampleOnly ? '示例试玩 · 无需麦克风' : '本机编排 · 录音不上传，刷新即清空';
    if (screen === 'invite') content = renderInvite();
    if (screen === 'preview') content = renderPreview();
    if (screen === 'result') {
      song = score.local(takes, target);
      track = song.mix;
      const tracks = `<div class="tracks" role="group" aria-label="声部对照">
          <button data-action="mix" aria-pressed="true">合奏</button>
          ${names.map((name, i) => `<div class="part">
            <button data-action="solo" data-id="${i}" aria-pressed="false" aria-label="独听${name}">${name}</button>
            <button data-action="mute" data-id="${i}" aria-pressed="false" aria-label="静音${name}">静音</button>
          </div>`).join('')}
        </div>`;
      content = heading('三声合拍！', `第三位回应了${names[target]} · 19.2 秒合奏`) +
        `<div class="now"><span class="playing-part"></span>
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
  function selectStyle(style, autoplay = true) {
    const take = takes[person];
    stop();
    audition = null;
    take.style = style;
    if (autoplay) {
      take.confirmed = false;
    }
    song = null;
    panel.querySelectorAll('[data-style]').forEach(b => b.setAttribute('aria-pressed', b.dataset.style === style));
    take.hits = take.toneHits;
    if (autoplay && person === 1 && isStyle(style) && take.hits.length === 1 && takes[0]?.confirmed) {
      const pair = score.audition(takes, target, person);
      if (pair.melody) audition = pair;
    }
    previewControls();
    const description = panel.querySelector('.description');
    if (audition?.melody) description.textContent = relayTip();
    else if (person === 1 && isStyle(style)) {
      const melody = new Set(takes[0].hits.map(h => h.midi).filter(Boolean)).size >= 2;
      description.textContent = melody ? '这次接节奏。想接旋律，试试只敲一下，留些余响。' :
        '第一段的音高变化不明显，试试接节奏。';
    } else description.textContent = tips[take.style];
    drawWave(currentAudio());
    paintPlayer(0);
    playbackButtons();
    if (autoplay && !document.hidden && !modal.open) listen();
  }

  function relayTip() {
    return demo ? '本机试听 · 先听哼唱，再听杯子唱' : '本机试听 · 第一位的旋律，你的音色';
  }

  function previewControls() {
    const style = takes[person].style;
    for (const button of panel.querySelectorAll('[data-action="next"],[data-action="audition"]')) {
      button.disabled = !isStyle(style);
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
      description.textContent = tips[takes[person].style];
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
    if (capture || (sampleOnly && !useExample)) return;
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
    capture?.abort();
    capture = null;
    stop();
    song = null;
    takes.length = 0;
    person = target = 0;
    demo = false;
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

  function help() {
    dialog('三个人，一部手机', `
        <ol>
          <li><b>1</b><div>录下你的节奏或旋律<p>点「用示例试玩」，依次听哼唱、杯响和钥匙声。点「传给朋友」就能继续。</p></div></li>
          <li><b>2</b><div>让杯子唱出来<p>第二位用一次杯响接话。听到清晰的旋律和余响时，杯声会接着唱。敲多下就跟着节奏接。可以换风格或听原声对照。</p></div></li>
          <li><b>3</b><div>选个人回应<p>第三位选好要接的人，再加入自己的声音。合奏时先听三段独奏，再听两人的问答。</p></div></li>
        </ol>
        <p>${sampleOnly ? '当前页面仅开放合成示例。' : '也可以录音或选取最多 3 秒的音频，轮流试试「人声润色」和「八音盒」。录音只在设备内处理。'}试玩版不提供云端作曲和实录乐器库。</p>
        <p>合奏时点名字独听，点「静音」做对照。右上角可撤回一段或清空本轮。</p>
        ${button('dismiss', 'check', '知道了')}`);
  }

  function nextParticipant() {
    // 换风格时也能撤回其他人的录音。先处理尚未确认的声部，再补录缺席者。
    person = [0, 1, 2].find(i => !takes[i]?.confirmed) ?? 2;
    show(takes[person] && !takes[person].confirmed ? 'preview' : 'invite');
  }

  function advance() {
    if (!isStyle(takes[person]?.style)) return;
    stop();
    takes[person].confirmed = true;
    if (person < 2) {
      nextParticipant();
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
    const voice = styles[takes[id]?.style];
    panel.querySelector('.description').textContent = song.solo != null ?
      `独听${names[id]} · ${voice}` : song.muted != null ?
        `${names[id]}已静音 · 其余声部继续` : `第三位回应了${names[target]} · 19.2 秒合奏`;
    if (resume) listen();
    else {
      drawWave(track);
      paintPlayer(position);
    }
  }

  function removeTake(id) {
    stop();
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
      case 'demo': record(true); break;
      case 'record': record(demo); break;
      case 'cancel':
        if (capture) cancelCapture();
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
      case 'audition': auditionPair(); break;
      case 'mix':
      case 'solo':
      case 'mute': hearPart(b); break;
      case 'discard': removeTake(person); break;
      case 'remove': removeTake(Number(b.dataset.id)); break;
      case 'change': show('invite'); song = null; break;
      case 'restyle':
        dialog('换谁的风格？', `<p>保留三段声音。换一种风格，再听一次合奏。</p>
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
        dialog('管理本轮声音', `<p>撤回一段会删除相关预览和合奏，保留其余录音。</p>
          <div class="remove">${takes.map((t, i) => `<button data-action="remove" data-id="${i}">撤回${names[i]}</button>`).join('')}</div>
          ${button('restart', 'again', '清空并重来')}`);
        break;
      case 'help': help(); break;
      case 'dismiss': modal.close(); break;
      case 'restart': reset(); break;
    }
  });
  modal.addEventListener('close', () => {
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    previousFocus = null;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (capture) cancelCapture();
      else if (playing) stop(true);
    }
  });
  window.addEventListener('pagehide', reset);
  show('invite', '', false);
})();
