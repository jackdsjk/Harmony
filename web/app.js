(() => {
  const audio = window.HarmonySound;
  const panel = document.querySelector('#panel');
  const steps = document.querySelector('#steps');
  const modal = document.querySelector('#modal');
  const feedback = document.querySelector('#feedback');
  const singers = [...document.querySelectorAll('.performer')];
  const clips = ['voice', 'cup', 'keys'];
  const names = ['哼唱', '敲杯', '钥匙'];
  const prompts = [
    ['一人一声，<br><span>凑首歌吧！</span>', '先哼个小调，再把手机传给朋友。'],
    ['接上这一句！', '轮到第二位，敲两下杯子回应朋友。'],
    ['你想接谁？', '点一下听对比，钥匙会跟着对方的节奏响。']
  ];
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${name}"/></svg>`;
  const primary = (action, symbol, label) =>
    `<button class="primary" data-action="${action}">${icon(symbol)}${label}</button>`;
  const secondary = (kind, label) =>
    `<button class="secondary" data-action="listen" data-kind="${kind}">${icon('play')}${label}</button>`;
  const heading = (title, text) => `<h1 tabindex="-1">${title}</h1><p class="description">${text}</p>`;
  const progress = (kind, label) => `
    <div class="player">
      <button class="toggle" data-action="listen" data-kind="${kind}" aria-label="播放${label}">${icon('play')}</button>
      <div class="wave" aria-hidden="true"></div>
      <time>${audio.duration(kind).toFixed(1)} 秒</time>
    </div>`;

  let person = 0;
  let target = 0;
  let screen = 'invite';
  let playing = '';
  let paused = '';
  let position = 0;
  let frame, run = 0;
  let previousFocus;

  function choices() {
    return `<div class="choices">${[0, 1].map(id => `
      <button data-action="target" data-id="${id}" aria-pressed="${target === id}">
        <span>${icon('play')}</span>${names[id]} · ${id ? '两下' : '三声'}
      </button>`).join('')}</div>`;
  }

  function show(next, focus = true) {
    stop();
    screen = next;
    document.body.dataset.screen = next;
    document.body.dataset.person = person;
    const song = screen === 'result';
    const stage = song ? 3 : person;
    steps.innerHTML = ['起个头', '接一句', '选人接'].map((label, i) =>
      `<li class="${i < stage ? 'done' : ''}" ${stage === i ? 'aria-current="step"' : ''}>
         <b>${i < stage ? icon('check') : i + 1}</b>${label}</li>`).join('');
    document.querySelector('[data-action="reset"]').hidden = person === 0 && screen === 'invite';
    if (screen === 'invite') {
      const extras = [secondary('song', '先听听示例'), secondary('voice', '再听一遍哼唱'), ''][person];
      panel.innerHTML = heading(...prompts[person]) + (person === 2 ? choices() : '') +
        `<div class="actions">${primary('record', 'mic', '录一声')}${extras}</div>`;
    } else if (screen === 'preview') {
      const description = ['听完这段哼唱，把手机传给第二位。', '两声杯响，换第三位来接。', '钥匙接上了' + names[target] + '，来听完整合奏。'][person];
      panel.innerHTML = heading(['第一声有了！', '接得漂亮！', '三人到齐啦！'][person], description) +
        progress(clips[person], names[person]) +
        `<div class="actions">${primary('next', person === 2 ? 'play' : 'arrow', person === 2 ? '一起听' : '传给朋友')}
        <button class="secondary" data-action="back">${icon('back')}${person === 2 ? '重新选人' : '重新录'}</button></div>`;
    } else {
      panel.innerHTML = heading('三声合拍！', `钥匙跟着${names[target]}响了${target ? '两' : '三'}下 · 19.2 秒合奏`) +
        progress('song', '合奏') +
        `<div class="actions">${primary('restart', 'again', '再玩一轮')}
        <button class="secondary" data-action="back">${icon('back')}换个人接</button></div>`;
    }
    if (focus) panel.querySelector('h1').focus({ preventScroll: true });
  }

  function activeSinger(kind, t) {
    if (kind === 'reply') return t < 2.4 ? target : 2;
    if (kind !== 'song') return clips.indexOf(kind);
    if (t < 7.2) return Math.floor(t / 2.4);
    if (t < 9.6) return t < 8.4 ? 0 : 1;
    if (t < 14.4) return t < 12 ? target : 2;
    if (t < 16.8) return t < 15.6 ? target : 2;
    return t < 18 ? 1 : t < 18.6 ? -1 : 3;
  }

  function paintPlayer(kind, t) {
    const active = playing ? activeSinger(kind, t) : -1;
    for (const singer of singers) {
      singer.classList.toggle('live', active === 3 || singer.id === 'singer' + active);
    }
    const meter = panel.querySelector('.player');
    if (!meter) return;
    const length = audio.duration(kind);
    meter.style.setProperty('--filled', (100 * t / length) + '%');
    const label = ((t > 0 && t < length) ? length - t : length).toFixed(1) + ' 秒';
    if (meter.querySelector('time').textContent !== label) meter.querySelector('time').textContent = label;
  }

  function playbackButtons() {
    for (const button of panel.querySelectorAll('[data-kind]')) {
      const kind = button.dataset.kind;
      const active = playing === kind;
      button.querySelector('use').setAttribute('href', active ? '#pause' : '#play');
      const name = kind === 'song' ? '合奏' : names[clips.indexOf(kind)];
      const label = active ? '暂停' : paused === kind ? '继续播放' : '播放';
      if (button.classList.contains('toggle')) button.setAttribute('aria-label', label + name);
      else {
        button.dataset.initial ??= button.textContent;
        button.lastChild.textContent = active || paused === kind ? label : button.dataset.initial;
      }
    }
    document.querySelector('.art').classList.toggle('sounding', Boolean(playing));
    panel.querySelectorAll('[data-action="target"]').forEach(button => {
      const chosen = Number(button.dataset.id) === target;
      button.setAttribute('aria-pressed', chosen);
      button.querySelector('use').setAttribute('href', playing === 'reply' && chosen ? '#pause' : '#play');
    });
  }

  function stop(pause = false) {
    run++;
    cancelAnimationFrame(frame);
    audio.stop();
    paused = pause ? playing : '';
    position = pause ? audio.time() : 0;
    const last = playing;
    playing = '';
    if (last) paintPlayer(last, position);
    playbackButtons();
    feedback.textContent = '';
  }

  async function listen(kind, restart = false) {
    if (kind === playing && !restart) return stop(true);
    const offset = paused === kind && !restart ? position : 0;
    stop();
    playing = kind;
    const ticket = run;
    playbackButtons();
    try {
      await audio.play(kind, target, offset);
      if (ticket !== run) return;
      const wave = panel.querySelector('.wave');
      if (wave) {
        const peaks = audio.peaks(57);
        const max = Math.max(.001, ...peaks);
        wave.innerHTML = peaks.map(value =>
          `<i style="height:${Math.round(6 + 90 * Math.sqrt(value / max))}%"></i>`).join('');
      }
    } catch {
      if (ticket === run) {
        stop();
        feedback.textContent = '暂时无法播放，请检查浏览器声音设置后重试。';
      }
      return;
    }
    function tick() {
      if (run !== ticket) return;
      const time = audio.time();
      if (time >= audio.duration(kind)) return stop();
      paintPlayer(kind, time);
      frame = requestAnimationFrame(tick);
    }
    tick();
  }

  function openModal(reset) {
    if (playing) stop(true);
    previousFocus = document.activeElement;
    modal.innerHTML = `
      <button class="icon-btn dismiss" data-action="dismiss" aria-label="关闭" autofocus>${icon('close')}</button>
      <h2 id="modal-title">${reset ? '重新开始这一轮？' : '三个人，一部手机'}</h2>
      ${reset ? '<p>当前的接力进度会清空，从第一位重新开始。</p>' : `
        <ol>
          <li><b>1</b><div>第一位哼个小调<p>点「录一声」，听完传给下一位。</p></div></li>
          <li><b>2</b><div>第二位敲两下杯子<p>听听朋友的声音，再接上一句。</p></div></li>
          <li><b>3</b><div>第三位选一个人接<p>切换哼唱和敲杯，听钥匙跟着变节奏，再一起听完整合奏。</p></div></li>
        </ol>
        <p>本版使用合成示例，点击「录一声」会播放预设声音，不采集你的声音。</p>`}
      ${primary(reset ? 'restart' : 'dismiss', reset ? 'again' : 'check', reset ? '重新开始' : '知道了')}`;
    modal.showModal();
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    switch (button.dataset.action) {
      case 'record':
        show('preview');
        listen(clips[person]);
        break;
      case 'next':
        if (person === 2) {
          show('result');
          listen('song');
        } else {
          person++;
          show('invite');
        }
        break;
      case 'back': show('invite'); break;
      case 'target': {
        const changed = target !== Number(button.dataset.id);
        target = Number(button.dataset.id);
        listen('reply', changed);
        break;
      }
      case 'listen': listen(button.dataset.kind); break;
      case 'reset': openModal(true); break;
      case 'help': openModal(false); break;
      case 'dismiss': modal.close(); break;
      case 'restart':
        if (modal.open) modal.close();
        person = target = 0;
        show('invite');
        break;
    }
  });
  modal.addEventListener('close', () => previousFocus?.focus());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) stop(true);
  });
  window.addEventListener('pagehide', () => stop());
  show('invite', false);
})();
