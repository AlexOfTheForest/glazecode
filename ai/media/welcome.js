// First-run screen: language, then an optional tour over a small model of the app.
(function () {
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: (m) => window.__mockHost && window.__mockHost(m) };
  const send = (m) => vscode.postMessage(m);
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const TEXT = window.WELCOME_TEXT;

  let lang = 'en';
  let langs = [];
  let model = '';
  let editorLang = 'en';
  let restart = false;
  let menusBusy = false;
  let step = 0;
  const t = (k, vars = {}) => String((TEXT[lang] && TEXT[lang][k]) || TEXT.en[k] || k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? '');

  // Each step lights up one part of the little app. `act` is the button that opens the real thing.
  const STEPS = [
    { k: 's1', spot: 'model', act: 'setup' },
    { k: 's2', spot: 'chat', act: 'chat' },
    { k: 's3', spot: 'mode', act: 'agents', menu: 'mode' },
    { k: 's4', spot: 'model', menu: 'model' },
    { k: 's5', spot: 'input', menu: 'slash' },
    { k: 's6', spot: 'editor' },
    { k: 's7', spot: 'log', act: 'log' },
    { k: 's8', spot: 'preview' },
  ];

  const LOGO = '<svg class="logo" viewBox="0 0 24 24"><rect class="tile" x="1" y="1" width="22" height="22" rx="5"/><rect class="glass" x="9.8" y="8.9" width="4.4" height="8.1"/><g class="ink"><rect x="5" y="5" width="9.2" height="11.1"/><rect x="9.8" y="7.9" width="9.2" height="11.1"/></g></svg>';
  const app = $('#app');

  function swap(html) {
    const old = $('.screen', app);
    const el = document.createElement('div');
    el.className = 'screen in';
    el.innerHTML = html;
    if (old) { old.classList.add('out'); setTimeout(() => old.remove(), 260); }
    app.appendChild(el);
    return el;
  }

  // ---------- 1. language ----------
  function languageScreen() {
    const el = swap(`
      <div class="card lang">
        ${LOGO}
        <h1 data-t="hello"></h1>
        <h2 data-t="pick"></h2>
        <p class="sub" data-t="pickSub"></p>
        <div class="grid">${langs.map((l) => `<button class="lg" data-code="${esc(l.code)}"><b>${esc(l.name)}</b><small>${esc(l.en)}</small></button>`).join('')}</div>
        <div class="foot"><button class="btn primary" data-go data-t="next"></button></div>
      </div>`);
    const paint = () => {
      el.querySelectorAll('[data-t]').forEach((x) => (x.textContent = t(x.dataset.t)));
      el.querySelectorAll('.lg').forEach((b) => b.classList.toggle('on', b.dataset.code === lang));
      document.documentElement.lang = lang;
    };
    el.querySelectorAll('.lg').forEach((b) => {
      b.onclick = () => { lang = b.dataset.code; paint(); };
      b.ondblclick = () => go();
    });
    const go = () => { send({ type: 'language', code: lang }); menusBusy = lang !== 'en' && !editorLang.startsWith(lang.split('-')[0]); tourQuestion(); };
    $('[data-go]', el).onclick = go;
    paint();
    const cur = $('.lg.on', el);
    if (cur) cur.focus();
  }

  // ---------- 2. tour or not ----------
  function tourQuestion() {
    const name = (langs.find((l) => l.code === lang) || {}).name || '';
    const el = swap(`
      <div class="card ask">
        ${LOGO}
        <h2>${esc(t('tourQ'))}</h2>
        <p class="sub">${esc(t('tourSub'))}</p>
        ${menusBusy ? `<p class="menus"><span class="spin"></span>${esc(t('menus', { lang: name }))}</p>` : ''}
        <div class="foot two"><button class="btn" data-no>${esc(t('no'))}</button><button class="btn primary" data-yes>${esc(t('yes'))}</button></div>
      </div>`);
    $('[data-yes]', el).onclick = () => { step = 0; tour(); };
    $('[data-no]', el).onclick = () => finish(false);
    $('[data-yes]', el).focus();
  }

  // ---------- 3. the tour ----------
  // A small drawing of Glazecode itself: cards on a dark frame, chat in the left card, editor on the right.
  function mini() {
    const sw = ['<path d="M4 2.5h5l3 3v8H4z"/>', '<circle cx="7" cy="7" r="3.5"/><path d="M9.5 9.5 13 13"/>', '<circle cx="5" cy="4" r="1.5"/><circle cx="5" cy="12" r="1.5"/><circle cx="11" cy="6" r="1.5"/><path d="M5 5.5v5M11 7.5c0 2-6 1.5-6 3"/>', '<rect x="3" y="3" width="4" height="4"/><rect x="9" y="3" width="4" height="4"/><rect x="3" y="9" width="4" height="4"/><rect x="9" y="9" width="4" height="4"/>', '<rect x="3" y="3" width="6" height="8"/><rect x="7" y="5" width="6" height="8"/>', '<circle cx="5" cy="4" r="1.5"/><circle cx="5" cy="12" r="1.5"/><circle cx="11" cy="4" r="1.5"/><path d="M5 5.5v5M11 5.5c0 3-6 2-6 5"/>'];
    return `
      <div class="mini">
        <div class="m-title"><span class="m-mark"></span><span class="m-word">glazecode</span><span class="m-search">my-website</span><span class="m-gear"></span></div>
        <div class="m-body">
          <div class="m-card m-side" data-spot="chat">
            <div class="m-switch"><span class="m-burger"><i></i><i></i><i></i></span><span class="m-seg">${sw.map((d, i) => `<i class="${i === 4 ? 'on' : ''}"><svg viewBox="0 0 16 16">${d}</svg></i>`).join('')}</span></div>
            <div class="m-vtitle">Chat</div>
            <div class="m-msg u"></div><div class="m-msg a"></div><div class="m-msg a s"></div>
            <div class="m-pop" data-pop="mode"><b>Agent</b><b>Ask</b><b>Team</b><b class="own">Reviewer</b></div>
            <div class="m-pop" data-pop="model"><b>${esc(model || 'qwen2.5-coder:7b')}</b><b>claude-sonnet</b><b>gpt-5</b></div>
            <div class="m-pop" data-pop="slash"><b>/compact</b><b>/clear</b><b>/team</b></div>
            <div class="m-comp" data-spot="input">
              <div class="m-in"><span class="caret"></span></div>
              <div class="m-pills"><span class="m-pill" data-spot="mode"><svg viewBox="0 0 16 16"><path d="M6 4.5 2.5 8 6 11.5M10 4.5 13.5 8 10 11.5"/></svg>Agent</span><span class="m-pill mono" data-spot="model"><i class="m-dot"></i>${esc(model || 'qwen2.5-coder')}</span><span class="m-send"></span></div>
            </div>
          </div>
          <div class="m-right">
            <div class="m-card m-editor" data-spot="editor">
              <div class="m-tabs"><span class="m-tab">index.html</span><span class="m-tab dim">style.css</span><span class="m-keep">Keep</span><span class="m-undo">Undo</span></div>
              <div class="m-code"><div class="m-line"></div><div class="m-line w6"></div><div class="m-line add"></div><div class="m-line add w7"></div><div class="m-line del w5"></div><div class="m-line w8"></div><div class="m-line w4"></div></div>
              <div class="m-preview" data-spot="preview"><div class="pv-bar"></div><div class="pv-hero"></div><div class="pv-row"><i></i><i></i><i></i></div></div>
            </div>
            <div class="m-card m-log" data-spot="log"><span>AI traffic log</span><div class="m-line w8"></div><div class="m-line w5"></div></div>
          </div>
        </div>
        <div class="m-status"><span class="m-err">⊗ 0</span><span class="m-model">${esc(model || 'qwen2.5-coder')}</span></div>
      </div>`;
  }

  function tour() {
    const s = STEPS[step];
    const last = step === STEPS.length - 1;
    const sample = t('sample');
    const el = swap(`
      <div class="card tour">
        <div class="stage">${mini()}</div>
        <div class="txt">
          <div class="count">${esc(t('step', { n: step + 1, m: STEPS.length }))}</div>
          <h2>${esc(t(s.k + 't'))}</h2>
          <p>${esc(t(s.k))}</p>
          ${s.k === 's1' && model ? `<p class="ok"><i class="okdot"></i>${esc(t('s1ok', { model }))}</p>` : ''}
          ${last ? `<div class="sample">${esc(sample)}</div>` : ''}
          <div class="acts">
            ${s.act ? `<button class="btn" data-act="${s.act}">${esc(t(s.k + 'b'))}</button>` : ''}
            ${last ? `<button class="btn" data-try>${esc(t('s8b'))}</button>` : ''}
            ${last && restart ? `<button class="btn" data-restart>${esc(t('restart'))}</button>` : ''}
          </div>
        </div>
        <div class="nav">
          <button class="link" data-skip>${last ? '' : esc(t('skip'))}</button>
          <div class="dots">${STEPS.map((_, i) => `<i class="${i === step ? 'on' : i < step ? 'done' : ''}"></i>`).join('')}</div>
          <div class="pn">${step ? `<button class="btn" data-back>${esc(t('back'))}</button>` : ''}<button class="btn primary" data-next>${esc(last ? t('finish') : t('next'))}</button></div>
        </div>
      </div>`);
    // light up this step's part of the app
    el.querySelectorAll(`[data-spot="${s.spot}"]`).forEach((x) => x.classList.add('spot'));
    if (s.menu) setTimeout(() => { const p = $(`[data-pop="${s.menu}"]`, el); if (p) p.classList.add('open'); }, 350);
    if (s.spot === 'input') typeSlash(el);
    $('.mini', el).classList.add('focus-' + s.spot);
    $('[data-next]', el).onclick = () => (last ? finish(false) : (step++, tour()));
    const back = $('[data-back]', el); if (back) back.onclick = () => { step--; tour(); };
    $('[data-skip]', el).onclick = () => finish(false);
    const act = $('[data-act]', el); if (act) act.onclick = () => send({ type: 'action', id: act.dataset.act });
    const tr = $('[data-try]', el); if (tr) tr.onclick = () => { send({ type: 'action', id: 'try', text: sample }); finish(false, true); };
    const rs = $('[data-restart]', el); if (rs) rs.onclick = () => finish(true);
    $('[data-next]', el).focus();
  }

  function typeSlash(el) {
    const box = $('.m-in', el);
    let i = 0;
    const word = '/compact';
    const tick = () => { if (!box.isConnected) return; box.innerHTML = `${esc(word.slice(0, ++i))}<span class="caret"></span>`; if (i < word.length) setTimeout(tick, 110); };
    setTimeout(tick, 400);
  }

  function finish(withRestart, tried) {
    const card = $('.card', app);
    if (card) card.classList.add('bye');
    setTimeout(() => send({ type: 'finish', restart: withRestart, tried: !!tried }), 220);
  }

  document.addEventListener('keydown', (e) => {
    if (!$('.card.tour', app)) return;
    if (e.key === 'ArrowRight') { const n = $('[data-next]'); if (n) n.click(); }
    if (e.key === 'ArrowLeft') { const b = $('[data-back]'); if (b) b.click(); }
    if (e.key === 'Escape') finish(false);
  });

  window.addEventListener('message', ({ data: m }) => {
    if (m.type === 'init') {
      lang = TEXT[m.lang] ? m.lang : 'en';
      langs = m.langs; model = m.model || ''; editorLang = String(m.editorLang || 'en').toLowerCase();
      languageScreen();
    }
    if (m.type === 'menus') {
      restart = !!m.restart;
      menusBusy = false;
      const p = $('.menus');
      if (p) { const sp = $('.spin', p); if (sp) sp.replaceWith(Object.assign(document.createElement('span'), { className: restart ? 'tick' : '' })); }
    }
  });
  send({ type: 'ready' });
})();
