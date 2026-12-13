(() => {
  const audio = window.HarmonySound;
  const mic = window.HarmonyMic;
  const panel = document.querySelector('#panel');
  const steps = document.querySelector('#steps');
  const modal = document.querySelector('#modal');
  const feedback = document.querySelector('#feedback');
  const singers = [...document.querySelectorAll('.performer')];
  const names = ['第一位', '第二位', '第三位'];
  const styles = { raw: '原声', polish: '人声润色', instrument: '八音盒' };
  const tips = {
    raw: '听听刚才的声音，点下方切换效果。',
    polish: '保留你的音色，让音量更均匀。',
    instrument: '把刚才的音高和节奏变成琴音。'
  };
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${name}"/></svg>`;
  const button = (action, symbol, label, type = 'primary') =>
    `<button class="${type}" data-action="${action}">${icon(symbol)}${label}</button>`;
  const secondary = (...args) => button(...args, 'secondary');
  const heading = (title, text) => `<h1 tabindex="-1">${title}</h1><p class="description">${text}</p>`;
  const meter = () => '<div class="wave" aria-hidden="true">' + '<i></i>'.repeat(57) + '</div>';
  const player = () => `<div class="player">
    <button class="toggle" data-action="listen" aria-label="播放">${icon('play')}</button>
    ${meter()}<time></time></div>`;

  const takes = [];
  let person = 0, target = 0, demo = false;
  let screen, song, capture, previousFocus;
  let playing = false, position = 0, frame, run = 0;

  function clip(index) {
    const take = takes[index];
    return take[take.style] ??= window.HarmonyTimbre[take.style](take.raw);
  }

  function currentAudio() {
    if (screen === 'result') return song;
    return clip(screen === 'invite' ? target : person);
  }

  function saveTake(raw, style = 'polish') {
    takes[person] = { raw, style };
    song = null;
  }

  function renderInvite() {
    const selected = takes[2] && person === 2;
    const prompts = [
      ['一人一声，<br><span>凑首歌吧！</span>', '哼上 3 秒，听听你的声音变成八音盒。'],
      ['接上这一句！', demo ? '用两声杯响回应第一位。' : '敲两下杯子，或哼一小段来回应朋友。'],
      ['你想接谁？', selected ? '点选另一位，保留第三段声音重新合奏。' : '点选一段试听，再录下你的回答。']
    ];
    const choices = person !== 2 ? '' : `<div class="choices">${[0, 1].map(id => `
      <button data-action="target" data-id="${id}" aria-pressed="${target === id}">
        ${icon('play')}${names[id]} · ${styles[takes[id].style]}
      </button>`).join('')}</div>`;
    const primary = selected ? button('next', 'play', '再听合奏') :
      demo ? button('record', 'play', person === 1 ? '用敲杯示例' : '用钥匙示例') : button('record', 'mic', '录一声');
    const extra = person === 0 ? secondary('demo', 'play', '用示例试玩') :
      person === 1 ? secondary('listen', 'play', '再听第一位') :
      selected ? secondary('edit', 'back', '调整第三段') : '';
    return heading(...prompts[person]) + choices + `<div class="actions">${primary}${extra}</div>`;
  }

  function renderPreview() {
    const selected = takes[person].style;
    const controls = Object.entries(styles).map(([style, name], i) =>
      `<button data-action="style" data-style="${style}" aria-pressed="${selected === style}">
       ${icon(['mic', 'shine', 'music'][i])}${name}</button>`).join('');
    return heading(['第一声有了！', '接得漂亮！', '三人到齐啦！'][person], tips[selected]) +
      `<div class="styles" role="group" aria-label="声音风格">${controls}</div>` + player() +
      `<div class="actions">${person === 2 ? button('next', 'play', '一起听') : button('next', 'arrow', '传给朋友')}
       ${secondary('discard', 'again', demo ? '再试一次' : '删除并重录')}</div>`;
  }

  function show(next, content, focus = true) {
    stop();
    screen = next;
    document.body.dataset.screen = next;
    document.body.dataset.person = person;
    const stage = screen === 'result' ? 3 : person;
    steps.innerHTML = ['起个头', '接一句', '选人接'].map((label, i) =>
      `<li class="${i < stage ? 'done' : ''}" ${stage === i ? 'aria-current="step"' : ''}>
         <b>${i < stage ? icon('check') : i + 1}</b>${label}</li>`).join('');
    document.querySelector('nav').hidden = !!capture;
    document.querySelector('[data-action="reset"]').hidden = !takes.length && next === 'invite';
    document.querySelector('#privacy').textContent = demo ? '示例模式 · 使用合成声音，不开启麦克风' :
      window.__harmonyFixture ? '合成测试输入 · 未使用真实麦克风' : '录音只在本机处理，清空或刷新即删除';
    if (screen === 'invite') content = renderInvite();
    if (screen === 'preview') content = renderPreview();
    if (screen === 'result') {
      song = audio.arrange(takes.map((_, i) => clip(i)), target);
      content = heading('三声合拍！', `第三位回应了${names[target]} · 19.2 秒合奏`) + player() +
        `<div class="actions">${button('restart', 'again', '再玩一轮')}${secondary('change', 'back', '换个人接')}</div>`;
    }
    panel.innerHTML = content;
    if (focus) panel.querySelector('h1').focus({ preventScroll: true });
  }

  // 选中哪种音色，就把哪一份声音带进合奏。原声始终独立保留。
  function selectStyle(style) {
    const take = takes[person];
    stop();
    take.style = style;
    song = null;
    panel.querySelectorAll('[data-style]').forEach(b => b.setAttribute('aria-pressed', b.dataset.style === style));
    panel.querySelector('.description').textContent = tips[style];
    listen();
  }

  function paintPlayer(t) {
    let active = screen === 'invite' ? target : person;
    if (screen === 'result') active = [0, 1, 2, target, 2, 3][Math.floor(t / 3.6)];
    for (const singer of singers) {
      singer.classList.toggle('live', playing && (active === 3 || singer.id === 'singer' + active));
    }
    const widget = panel.querySelector('.player');
    if (!widget) return;
    const length = currentAudio().duration;
    widget.style.setProperty('--filled', (100 * t / length) + '%');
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
      b.querySelector('use').setAttribute('href', playing && active ? '#pause' : '#play');
      const label = playing && active ? '暂停' : position && active ? '继续播放' : '播放';
      const name = screen === 'preview' ? styles[takes[person].style] : screen === 'result' ? '合奏' : names[Number(b.dataset.id || 0)];
      b.setAttribute('aria-label', label + name);
    }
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
      const bars = panel.querySelectorAll('.player i');
      if (bars.length) {
        const peaks = audio.peaks(bars.length);
        const max = Math.max(.001, ...peaks);
        bars.forEach((bar, i) => bar.style.height = (6 + 90 * Math.sqrt(peaks[i] / max)) + '%');
      }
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

  async function record(useExample = false) {
    if (capture) return;
    const session = new AbortController();
    capture = session;
    show('waiting', heading(useExample ? '准备示例中' : '等待麦克风', useExample ? '即将试听合成声音。' : '允许后开始录音，最多 3 秒。') +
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
      const raw = useExample ? audio.example(person, target) :
        await mic.record(context, signal, beginMeter, () => {
          show('waiting', heading('正在处理', '已关闭麦克风，准备试听。') +
            `<div class="actions">${secondary('cancel', 'close', '取消')}</div>`);
        });
      if (signal.aborted) return;
      capture = null;
      if (person === 0) demo = useExample;
      saveTake(raw);
      show('preview');
      selectStyle('polish');
    } catch (e) {
      if (signal.aborted) return;
      capture = null;
      show('error', heading('再试一次吧', failures[e.name] || '没能读到录音，请重新尝试。') +
        `<div class="actions">${button('record', 'mic', '重新录制')}
         ${person === 0 ? secondary('demo', 'play', '用示例试玩') : secondary('cancel', 'back', '返回')}</div>`);
    } finally {
      clearTimeout(timeout);
    }
  }

  function reset() {
    capture?.abort();
    capture = null;
    stop();
    song = null;
    takes.length = 0;
    person = target = 0;
    demo = false;
    if (modal.open) modal.close();
    show('invite');
  }

  function openModal(restart) {
    if (playing) stop(true);
    previousFocus = document.activeElement;
    modal.innerHTML = `
      <button class="icon-btn dismiss" data-action="dismiss" aria-label="关闭" autofocus>${icon('close')}</button>
      <h2 id="modal-title">${restart ? '清空这一轮？' : '三个人，一部手机'}</h2>
      ${restart ? '<p>本轮录音、处理后的声音和合奏都会删除，无法恢复。</p>' : `
        <ol>
          <li><b>1</b><div>哼一小段<p>点「录一声」，允许麦克风后开始。最多 3 秒，也能提前停。</p></div></li>
          <li><b>2</b><div>挑个声音传给朋友<p>从原声、润色和八音盒里选一种。第二位听完再接一句。</p></div></li>
          <li><b>3</b><div>选个人回应<p>第三位选好要接的人再录一段。合奏时先听三段独奏，再听两人的问答。</p></div></li>
        </ol>
        <p>仅使用本机音效。每位参与者请亲自点录音。右上角可清空本轮，也可以用示例试玩。</p>`}
      ${button(restart ? 'restart' : 'dismiss', restart ? 'again' : 'check', restart ? '清空并重来' : '知道了')}`;
    modal.showModal();
  }

  document.addEventListener('click', event => {
    const b = event.target.closest('button[data-action]');
    if (!b) return;
    switch (b.dataset.action) {
      case 'demo': record(true); break;
      case 'record': record(demo); break;
      case 'cancel': capture ? cancelCapture() : show('invite'); break;
      case 'style': selectStyle(b.dataset.style); break;
      case 'next':
        stop();
        if (person === 2) {
          show('result');
          listen();
        } else {
          person++;
          show('invite');
        }
        break;
      case 'discard':
        stop();
        takes.pop();
        song = null;
        if (person === 0) demo = false;
        show('invite');
        break;
      case 'change': show('invite'); break;
      case 'edit': show('preview'); selectStyle(takes[person].style); break;
      case 'target': {
        const id = Number(b.dataset.id);
        if (id !== target) {
          stop();
          target = id;
          song = null;
          if (demo && takes[2]) saveTake(audio.example(2, target), takes[2].style);
        }
        listen();
        break;
      }
      case 'listen': listen(); break;
      case 'reset': openModal(true); break;
      case 'help': openModal(false); break;
      case 'dismiss': modal.close(); break;
      case 'restart': reset(); break;
    }
  });
  modal.addEventListener('close', () => previousFocus?.focus());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (capture) cancelCapture();
      else if (playing) stop(true);
    }
  });
  window.addEventListener('pagehide', reset);
  show('invite', '', false);
})();
