// Glazecode settings page (webview). Every control writes one glazecode.* setting.
(function () {
  const vscode = acquireVsCodeApi();
  const send = (m) => vscode.postMessage(m);
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- the page, described as data ----------
  const SECTIONS = [
    { id: 'setup', title: 'AI setup', icon: '<svg viewBox="0 0 16 16"><path d="M5.5 2.5v3M10.5 2.5v3M4 5.5h8v2.5a4 4 0 0 1-8 0zM8 12v1.5"/></svg>', rows: [{ kind: 'local' }, { kind: 'cloud' }] },
    { id: 'agents', title: 'Agents', icon: '<svg viewBox="0 0 16 16"><circle cx="8" cy="5.5" r="2.5"/><path d="M3.5 13.5c.6-2.5 2.4-3.8 4.5-3.8s3.9 1.3 4.5 3.8"/></svg>', rows: [{ kind: 'agents' }, { kind: 'team' }] },
    { id: 'extensions', title: 'Extensions', icon: '<svg viewBox="0 0 16 16"><path d="M6.5 2.5h3v2a1.5 1.5 0 0 0 3 0v-.5h1v3.5h-2a1.5 1.5 0 0 0 0 3h2v3.5H10v-2a1.5 1.5 0 0 0-3 0v2H2.5V10h1a1.5 1.5 0 0 0 0-3h-1V2.5h4z"/></svg>', rows: [{ kind: 'extensions' }] },
  { id: 'model', title: 'Model', icon: '<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.5"/><path d="M6.5 1.8V4M9.5 1.8V4M6.5 12v2.2M9.5 12v2.2M1.8 6.5H4M1.8 9.5H4M12 6.5h2.2M12 9.5h2.2"/></svg>', rows: [
      { kind: 'status' },
      { kind: 'connections' },
      { key: 'apiType', label: 'API style', desc: 'Most self-hosted servers (Ollama, LM Studio, vLLM, llama.cpp) speak the OpenAI style.', type: 'seg', options: [['openai', 'OpenAI-compatible'], ['anthropic', 'Anthropic']] },
      { key: 'baseUrl', label: 'Server address', desc: 'The base URL of your model server, usually ending in /v1.', type: 'text', placeholder: 'http://localhost:11434/v1', mono: true },
      { key: 'chatModel', label: 'Chat model', desc: 'The model that answers in the chat and builds projects.', type: 'text', placeholder: 'e.g. qwen2.5-coder:14b', mono: true, button: ['Pick…', 'glazecode.configureModel'] },
      { key: 'temperature', label: 'Creativity', desc: 'Low is precise and repeatable, high is more varied. 0.2 suits code.', type: 'range', min: 0, max: 1, step: 0.05, fmt: (v) => v.toFixed(2) },
      { key: 'maxTokens', label: 'Longest answer', desc: 'Upper limit per reply, in tokens. Cut-off answers continue automatically.', type: 'range', min: 512, max: 32768, step: 512, fmt: (v) => v.toLocaleString() },
    ] },
    { id: 'build', title: 'Building', icon: '<svg viewBox="0 0 16 16"><path d="M2.5 13.5h11M4 13.5V8l4-3 4 3v5.5M6.5 13.5V10h3v3.5"/></svg>', rows: [
      { key: 'agent.stepByStep', label: 'Step-by-step mode', type: 'seg', options: [['auto', 'Auto'], ['always', 'Always'], ['off', 'Off']], descs: {
        auto: 'New websites, apps and long requests get a short plan first, then are built one small step at a time. Small requests are answered directly.',
        always: 'Every request gets a plan first, then is built step by step.',
        off: 'Every request is answered in one go.' } },
      { key: 'agent.askFirst', label: 'Ask when a request is unclear', desc: 'The AI may ask up to 3 short questions before it starts, only when a wrong guess would waste the work.', type: 'toggle' },
      { key: 'deepThinking', label: 'Deep thinking', desc: 'The AI thinks longer before it answers: better for hard problems, slower for small ones. /think in the chat does the same.', type: 'toggle' },
      { key: 'agent.look', label: 'Look at finished pages', desc: 'Open a finished page in the browser on this PC, show how it looks, and repair what is broken. A model that can see gets the pictures too.', type: 'toggle' },
      { key: 'memory.enabled', label: 'Remember things about a project', desc: 'The AI keeps short notes in .glazecode/memory.md inside the project. You can read and change them.', type: 'toggle' },
      { key: 'docs.online', label: 'Look up package documentation online', desc: 'For packages that are not installed yet, from npm or PyPI. Only the package name is sent.', type: 'toggle' },
      { key: 'agent.autoPreview', label: 'Show the preview automatically', desc: 'Open the live preview as soon as the first page is written.', type: 'toggle' },
      { key: 'agent.autoRun', label: 'Run npm and the dev server', desc: 'Glazecode runs only npm install and npm run dev, in a terminal you can see. Never in Restricted Mode.', type: 'toggle' },
      { key: 'agent.autoContinue', label: 'Continue cut-off answers', desc: 'When the connection drops or the answer hits the length limit, carry on where it stopped.', type: 'toggle' },
      { key: 'agent.autoRepair', label: 'Repair errors automatically', desc: 'After building, check the editor, the browser console and the dev server, and let the AI fix what it finds (up to 3 times).', type: 'toggle' },
      { key: 'agent.creditLink', label: 'Credit Glazecode in the footer', desc: 'Add a small "Made with Glazecode" link to the footer of websites the Agent builds. It helps other people find Glazecode. You can also delete the line from the footer yourself.', type: 'toggle' },
      { key: 'fitContext', label: 'Fit the project to the model', desc: 'Send as much of your project as the model can read at once, when its server says how much that is.', type: 'toggle' },
      { key: 'maxContextChars', label: 'Project context', desc: 'How much of your project the AI sees with each message, for models that don\'t say how much they can read. More is slower on small models.', type: 'range', min: 4000, max: 120000, step: 2000, fmt: (v) => `${Math.round(v / 1000)}k chars` },
    ] },
    { id: 'complete', title: 'Autocomplete', icon: '<svg viewBox="0 0 16 16"><path d="M3 4.5h10M3 8h6M3 11.5h3.5"/><path d="M11 9.5v4"/></svg>', rows: [
      { key: 'autocomplete.enabled', label: 'Suggest code while typing', desc: 'Grey inline suggestions; press Tab to accept.', type: 'toggle' },
      { key: 'autocomplete.mode', label: 'How to ask', desc: 'Fill-in-the-middle is faster and better if your model supports it (most coder models do).', type: 'seg', options: [['fim', 'Fill-in-the-middle'], ['chat', 'Chat']] },
      { key: 'autocomplete.model', label: 'Autocomplete model', desc: 'Leave empty to use the chat model. A small, fast model works best.', type: 'text', placeholder: 'same as chat model', mono: true },
      { key: 'autocomplete.debounceMs', label: 'Wait before suggesting', desc: 'Pause after your last keystroke before asking the model.', type: 'range', min: 100, max: 1500, step: 50, fmt: (v) => `${v} ms` },
    ] },
    { id: 'privacy', title: 'Privacy & data', icon: '<svg viewBox="0 0 16 16"><path d="M8 2.2 13 4v4c0 3-2.2 5-5 5.8C5.2 13 3 11 3 8V4z"/></svg>', rows: [
      { kind: 'note', html: 'Glazecode has no account, no telemetry and no server of its own. Requests go only to the model server you set above.' },
      { key: 'log.saveToDisk', label: 'Keep a traffic log', desc: 'Save every request to your model server in a local file, with API keys removed, so you can check what was sent.', type: 'toggle', buttons: [['Open log', 'glazecode.openLog'], ['Open file', 'glazecode.openLogFile']] },
      { key: 'log.includeAutocomplete', label: 'Log autocomplete requests too', desc: 'These are frequent; turn off to keep the log short.', type: 'toggle' },
      { kind: 'chats' },
    ] },
    { id: 'app', title: 'App', icon: '<svg viewBox="0 0 16 16"><rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M2.5 6h11"/></svg>', rows: [
      { kind: 'support' },
      { key: 'language', label: 'Language', desc: 'For the welcome, the tour and the AI\'s answers. Editor menus: pick it again in the tour to download them.', type: 'select', options: [['', 'Same as I write'], ['en', 'English'], ['de', 'Deutsch'], ['es', 'Español'], ['fr', 'Français'], ['it', 'Italiano'], ['pt-br', 'Português (Brasil)'], ['pl', 'Polski'], ['cs', 'Čeština'], ['ru', 'Русский'], ['tr', 'Türkçe'], ['ja', '日本語'], ['ko', '한국어'], ['zh-cn', '简体中文']], buttons: [['Show the tour again', 'glazecode.welcome']] },
      { key: 'home.showOnStartup', label: 'Show Home when Glazecode starts', type: 'toggle' },
      { key: 'update.checkAutomatically', label: 'Check for updates and show them', desc: 'A few seconds after every start, Glazecode asks GitHub if there is a new version and shows an Update button. Turn off to never see update notices. Nothing installs without your click.', type: 'toggle', buttons: [['Check now', 'glazecode.checkForUpdates']] },
      { kind: 'links', title: 'Look', items: [['Color theme…', 'workbench.action.selectTheme'], ['File icons…', 'workbench.action.selectIconTheme']] },
      { kind: 'links', title: 'Editor tools', items: [['Command Palette', 'workbench.action.showCommands'], ['Extensions', 'workbench.view.extensions'], ['Keyboard shortcuts', 'workbench.action.openGlobalKeybindings'], ['Snippets', 'workbench.action.openSnippets'], ['Tasks', 'workbench.action.tasks.runTask'], ['Profiles', 'workbench.profiles.actions.manageProfiles']] },
      { kind: 'links', title: 'Every setting', items: [['All editor settings', 'workbench.action.openSettings'], ['Edit settings.json', 'workbench.action.openSettingsJson']] },
    ] },
    { id: 'advanced', title: 'Advanced', icon: '<svg viewBox="0 0 16 16"><path d="M3 5h10M3 11h10"/><circle cx="6" cy="5" r="1.4"/><circle cx="10" cy="11" r="1.4"/></svg>', rows: [
      { key: 'systemPrompt', label: 'Custom instructions', desc: 'Replaces Glazecode\'s built-in instructions for the chat. Leave empty to use the default.', type: 'area', placeholder: 'Glazecode default' },
    ] },
  ];

  let state = { values: {}, hasKey: false, chats: 0, version: '' };
  const rowEls = new Map();

  // ---------- controls ----------
  function toggle(row) {
    const b = document.createElement('button');
    b.className = 'switch';
    b.setAttribute('role', 'switch');
    b.addEventListener('click', () => { const v = !b.classList.contains('on'); paintToggle(b, v); send({ type: 'set', key: row.key, value: v }); });
    return b;
  }
  function paintToggle(b, v) { b.classList.toggle('on', !!v); b.setAttribute('aria-checked', String(!!v)); }

  function seg(row) {
    const box = document.createElement('div');
    box.className = 'seg';
    box.innerHTML = '<span class="thumb"></span>' + row.options.map(([v, l]) => `<button data-v="${esc(v)}">${esc(l)}</button>`).join('');
    box.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      paintSeg(box, b.dataset.v, row);
      send({ type: 'set', key: row.key, value: b.dataset.v });
    });
    return box;
  }
  function paintSeg(box, v, row) {
    const btns = [...box.querySelectorAll('button')];
    const b = btns.find((x) => x.dataset.v === v) || btns[0];
    btns.forEach((x) => x.classList.toggle('on', x === b));
    const th = $('.thumb', box);
    requestAnimationFrame(() => { th.style.width = b.offsetWidth + 'px'; th.style.transform = `translateX(${b.offsetLeft - 3}px)`; });
    if (row.descs) { const d = $('.desc', rowEls.get(row.key)); d.textContent = row.descs[v] || ''; }
  }

  function range(row) {
    const box = document.createElement('div');
    box.className = 'range';
    box.innerHTML = `<input type="range" min="${row.min}" max="${row.max}" step="${row.step}"><output></output>`;
    const inp = $('input', box);
    let t;
    inp.addEventListener('input', () => {
      paintRange(box, Number(inp.value), row);
      clearTimeout(t);
      t = setTimeout(() => send({ type: 'set', key: row.key, value: Number(inp.value) }), 250);
    });
    return box;
  }
  function paintRange(box, v, row) {
    const inp = $('input', box);
    if (Number(inp.value) !== v) inp.value = v;
    const p = (v - row.min) / (row.max - row.min);
    inp.style.setProperty('--p', Math.max(0, Math.min(1, p)));
    $('output', box).textContent = row.fmt ? row.fmt(v) : v;
  }

  function select(row) {
    const box = document.createElement('div');
    box.className = 'field select';
    box.innerHTML = `<select>${row.options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`;
    $('select', box).onchange = (e) => send({ type: 'set', key: row.key, value: e.target.value });
    return box;
  }

  function text(row, area) {
    const box = document.createElement('div');
    box.className = 'field' + (row.mono ? ' mono' : '') + (area ? ' area' : '');
    box.innerHTML = (area ? `<textarea rows="5" placeholder="${esc(row.placeholder || '')}"></textarea>` : `<input type="text" spellcheck="false" placeholder="${esc(row.placeholder || '')}">`) + '<span class="saved">saved</span>';
    const inp = $(area ? 'textarea' : 'input', box);
    const commit = () => {
      const v = inp.value.trim();
      if (v === String(state.values[row.key] ?? '')) return;
      send({ type: 'set', key: row.key, value: v });
      box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash');
    };
    inp.addEventListener('change', commit);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !area) inp.blur(); });
    return box;
  }

  function buttons(list) {
    const b = document.createElement('div');
    b.className = 'btns';
    b.innerHTML = list.map(([l, cmd]) => `<button class="btn" data-cmd="${esc(cmd)}">${esc(l)}</button>`).join('');
    return b;
  }

  // ---------- build the page ----------
  function build() {
    const app = $('#app');
    app.innerHTML = `
      <aside class="nav">
        <div class="brand"><svg viewBox="0 0 24 24"><rect class="tile" x="1" y="1" width="22" height="22" rx="5"/><rect class="glass" x="9.8" y="8.9" width="4.4" height="8.1"/><g class="ink"><rect x="5" y="5" width="9.2" height="11.1"/><rect x="9.8" y="7.9" width="9.2" height="11.1"/></g></svg><span>Settings</span></div>
        <nav>${SECTIONS.map((s) => `<a href="#${s.id}" data-sec="${s.id}"><i>${s.icon}</i>${esc(s.title)}</a>`).join('')}<span class="hl"></span></nav>
        <div class="ver" id="ver"></div>
      </aside>
      <main id="main"></main>`;
    const main = $('#main');
    for (const s of SECTIONS) {
      const sec = document.createElement('section');
      sec.id = 'sec-' + s.id;
      sec.innerHTML = `<h2>${esc(s.title)}</h2><div class="card"></div>`;
      const card = $('.card', sec);
      for (const row of s.rows) card.appendChild(buildRow(row));
      main.appendChild(sec);
    }
    // nav: smooth scroll + highlight the visible section
    app.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-sec]');
      if (a) { e.preventDefault(); document.getElementById('sec-' + a.dataset.sec).scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      const b = e.target.closest('[data-cmd]');
      if (b) { press(b); send({ type: 'command', command: b.dataset.cmd }); }
      if (e.target.closest('[data-test]')) { press(e.target.closest('[data-test]')); testing(); send({ type: 'test' }); }
      if (e.target.closest('[data-clear]')) send({ type: 'clearChats' });
    });
    // highlight the section whose heading has scrolled past the top
    const secs = [...main.querySelectorAll('section')];
    let ticking = false;
    main.addEventListener('scroll', () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        let cur = secs[0];
        for (const s of secs) if (s.offsetTop - main.scrollTop <= 90) cur = s;
        highlight(cur.id.slice(4));
      });
    });
    highlight(SECTIONS[0].id);
  }

  function press(el) { el.classList.remove('pressed'); void el.offsetWidth; el.classList.add('pressed'); }

  function highlight(id) {
    const nav = $('.nav nav');
    const a = $(`a[data-sec="${id}"]`, nav);
    if (!a) return;
    nav.querySelectorAll('a').forEach((x) => x.classList.toggle('on', x === a));
    const hl = $('.hl', nav);
    hl.style.transform = `translateY(${a.offsetTop}px)`;
    hl.style.height = a.offsetHeight + 'px';
  }

  function buildRow(row) {
    const el = document.createElement('div');
    if (row.kind === 'status') {
      el.className = 'row status';
      el.innerHTML = `<div class="st-main"><span class="dot"></span><div><div class="st-model" id="stModel"></div><div class="st-host" id="stHost"></div><div class="st-note" id="stNote"></div></div></div>
        <div class="btns"><button class="btn primary" data-test>Test connection</button><button class="btn" data-cmd="glazecode.configureModel">Change model…</button><button class="btn" data-cmd="glazecode.setApiKey" id="keyBtn">Set API key…</button></div>
        <div class="test" id="testOut"></div>`;
      return el;
    }
    if (row.kind === 'support') {
      el.className = 'row support';
      el.id = 'supportRow';
      el.innerHTML = '<div class="txt"><div class="label">Support Glazecode</div><div class="desc">Glazecode is free, with no paywall, ads or paid referrals. If it helps you, a small tip keeps it going.</div></div><div class="btns" id="supportBtns"></div>';
      return el;
    }
    if (row.kind === 'local') return localRow(el);
    if (row.kind === 'agents') {
      el.className = 'row agents';
      el.innerHTML = `<div class="txt"><div class="label">Your own agents</div><div class="desc">An agent is the chat with a job: a name, standing instructions and, if you like, its own model. Pick it from the mode menu under the chat box. <b>Agent</b> ones build and edit files, <b>Ask</b> ones only answer.</div></div>
        <div class="ag-list" id="agList"></div>
        <div class="ag-add"><button class="btn primary small" data-agnew>+ New agent</button><span class="ag-or">or start from</span><span id="agStarters"></span></div>`;
      return el;
    }
    if (row.kind === 'extensions') {
      el.className = 'row extensions';
      el.innerHTML = `<div class="txt"><div class="label">Make Glazecode your own</div><div class="desc">Extensions add agents and /commands to the chat, or anything else the editor can do. They are plain JavaScript: start from a working example, change it, install it with one click, and share it as a file or on the extension store.</div></div>
        <div class="ext-steps">
          <div><b>1</b><span>Start one</span><small>A small working extension in its own folder, opened in a new window.</small><button class="btn small primary" data-cmd="glazecode.newExtension">New extension</button></div>
          <div><b>2</b><span>Try it</span><small>Packs the open extension folder and installs it here.</small><button class="btn small" data-cmd="glazecode.installMyExtension">Install my extension</button></div>
          <div><b>3</b><span>Get more</span><small>Extensions other people made for Glazecode.</small><button class="btn small" data-cmd="glazecode.findExtensions">Find extensions</button></div>
        </div>
        <p class="fine">Tip: the <b>Extension builder</b> agent (Agents → start from) writes extensions for you.</p>`;
      return el;
    }
    if (row.kind === 'team') {
      el.className = 'row team';
      el.innerHTML = `<div class="txt"><div class="label">Team</div><div class="desc">Pick <b>Team</b> in the mode menu and several AIs share the work: a planner splits it into steps, builders write the code step by step, and a reviewer checks the finished project and fixes what it finds. Each can be a different model, for example a cheap fast one for building and a strong one for reviewing.</div></div>
        <div class="team-grid" id="teamGrid"></div>`;
      return el;
    }
    if (row.kind === 'connections') {
      el.className = 'row conns';
      el.innerHTML = '<div class="txt"><div class="label">Your models</div><div class="desc">Every server you connected. Switch between them with the model menu under the chat box.</div></div><div class="conn-list" id="connList"></div>';
      return el;
    }
    if (row.kind === 'cloud') return cloudRow(el);
    if (row.kind === 'note') { el.className = 'row note'; el.innerHTML = row.html; return el; }
    if (row.kind === 'chats') {
      el.className = 'row';
      el.innerHTML = '<div class="txt"><div class="label">Saved chats</div><div class="desc" id="chatsDesc"></div></div>';
      el.appendChild(buttons([['Browse…', 'glazecode.chatHistory']]));
      const del = document.createElement('button'); del.className = 'btn danger'; del.dataset.clear = '1'; del.textContent = 'Delete all';
      $('.btns', el).appendChild(del);
      return el;
    }
    if (row.kind === 'links') { el.className = 'row links'; if (row.title) el.innerHTML = `<div class="txt"><div class="label">${esc(row.title)}</div></div>`; el.appendChild(buttons(row.items)); return el; }

    el.className = 'row' + (row.type === 'area' || row.type === 'range' ? ' wide' : '');
    el.innerHTML = `<div class="txt"><div class="label">${esc(row.label)}</div><div class="desc">${esc(row.desc || '')}</div></div>`;
    const ctl = row.type === 'select' ? select(row) : row.type === 'toggle' ? toggle(row) : row.type === 'seg' ? seg(row) : row.type === 'range' ? range(row) : text(row, row.type === 'area');
    ctl.classList.add('ctl');
    if (row.type === 'text' && row.button) {
      const wrap = document.createElement('div'); wrap.className = 'ctl inline';
      wrap.appendChild(ctl); wrap.appendChild(buttons([row.button]));
      el.appendChild(wrap);
    } else el.appendChild(ctl);
    if (row.buttons) $('.txt', el).appendChild(buttons(row.buttons));
    rowEls.set(row.key, el);
    return el;
  }

  function testing() { const o = $('#testOut'); o.className = 'test busy'; o.textContent = 'testing…'; }

  // ---------- fill in values ----------
  function paint() {
    const v = state.values;
    for (const s of SECTIONS) for (const row of s.rows) {
      if (!row.key) continue;
      if (!rowEls.has(row.key)) continue;
      const el = rowEls.get(row.key);
      const ctl = $('.switch, .seg, .range, .field', el);
      if (row.type === 'select') $('select', el).value = v[row.key] ?? '';
      else if (row.type === 'toggle') paintToggle(ctl, v[row.key]);
      else if (row.type === 'seg') paintSeg(ctl, v[row.key], row);
      else if (row.type === 'range') paintRange(ctl, Number(v[row.key]), row);
      else { const i = $('input, textarea', ctl); if (document.activeElement !== i) i.value = v[row.key] ?? ''; }
    }
    // dependent rows look inactive
    const dim = (key, off) => { const el = rowEls.get(key); if (el) el.classList.toggle('dim', off); };
    ['autocomplete.mode', 'autocomplete.model', 'autocomplete.debounceMs'].forEach((k) => dim(k, !v['autocomplete.enabled']));
    dim('log.includeAutocomplete', !v['log.saveToDisk']);

    let host = v.baseUrl;
    try { host = new URL(v.baseUrl).host; } catch { /* keep */ }
    $('#stModel').textContent = v.chatModel || 'no model chosen yet';
    $('#stModel').classList.toggle('none', !v.chatModel);
    // what to expect from this model, said honestly
    const note = $('#stNote');
    note.textContent = '';
    for (const line of state.honest || []) { const d = document.createElement('div'); d.textContent = line; note.appendChild(d); }
    note.hidden = !(state.honest || []).length;
    const plan = v.apiType === 'chatgpt' || v.apiType === 'copilot';
    $('#stHost').textContent = plan ? `${v.apiType === 'copilot' ? 'GitHub Copilot' : 'ChatGPT plan'} · no API key needed` : `${host || 'no server'} · ${state.hasKey ? 'API key stored securely' : 'no API key'}`;
    $('#keyBtn').textContent = plan ? 'Sign in again…' : state.hasKey ? 'Change API key…' : 'Set API key…';
    $('#chatsDesc').textContent = `${state.chats} chat${state.chats === 1 ? '' : 's'} stored on this PC only.`;
    $('#ver').textContent = state.version ? `Glazecode ${state.version}` : '';
  }

  // ---------- AI setup: this PC ----------
  const RATING = {
    great: ['Fast', 'good'], ok: ['Works well', 'good'], slow: ['Slow', 'warn'], toobig: ['Too big', 'no'], nodisk: ['No space', 'no'],
  };
  const STAGES = {
    installer: 'Downloading Ollama, the free app that runs models', verify: 'Checking that the installer is signed by Ollama', install: 'Installing Ollama',
    start: 'Starting Ollama', model: 'Downloading the model', tune: 'Preparing the model for coding', connect: 'Connecting Glazecode', check: 'Testing the connection',
  };
  const fmtGB = (n) => (n == null ? '?' : n >= 10 ? Math.round(n) + ' GB' : (Math.round(n * 10) / 10) + ' GB');
  let scanData = null;
  let chosen = null;
  let showAll = false;
  let busy = false;
  let lastResult = ''; // the finished / failed message, kept across re-renders

  function localRow(el) {
    el.className = 'row local';
    el.innerHTML = `
      <div class="su-head">
        <div class="su-icon"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg></div>
        <div class="txt"><div class="label">Run AI on this PC</div>
          <div class="desc">Free and private: nothing you write leaves your PC, and it works offline. Glazecode checks what your PC can handle, then downloads and connects a coding model for you.</div></div>
        <button class="btn primary" data-scan>Check my PC</button>
      </div>
      <div class="su-body" id="suBody"></div>`;
    return el;
  }

  function scanning() {
    $('#suBody').innerHTML = '<div class="su-scan"><span class="spin"></span>Looking at memory, processor, graphics card and free space…</div>';
    $('[data-scan]').disabled = true;
  }

  function renderScan() {
    const body = $('#suBody');
    const d = scanData;
    $('[data-scan]').disabled = busy;
    $('[data-scan]').textContent = 'Check again';
    if (d.error) { body.innerHTML = `<div class="su-msg bad">Couldn't check this PC: ${esc(d.error)}</div>`; return; }
    const { hw, plan, ollama, current } = d;
    const rec = plan.models.find((m) => m.recommended);
    if (!chosen || !plan.models.some((m) => m.id === chosen && usable(m))) chosen = rec ? rec.id : null;
    const gpuText = hw.gpu ? (hw.gpu.shared ? `${hw.gpu.name} · up to ${fmtGB(hw.gpu.vram)} of the shared memory` : `${hw.gpu.name} · ${fmtGB(hw.gpu.vram)}`) : (hw.gpus[0] ? hw.gpus[0].name : 'none found');
    const chips = [
      ['Memory', fmtGB(hw.ram), hw.ram >= 16 ? 'good' : hw.ram >= 8 ? 'warn' : 'no'],
      ['Processor', `${hw.cores} threads`, hw.cores >= 8 ? 'good' : 'warn', hw.cpu],
      ['Graphics for AI', hw.gpu ? fmtGB(hw.gpu.vram) : 'not usable', hw.gpu ? (hw.gpu.vram >= 8 ? 'good' : 'warn') : 'no', gpuText],
      ['Free space', fmtGB(hw.disk), hw.disk == null || hw.disk >= 12 ? 'good' : hw.disk >= 5 ? 'warn' : 'no'],
    ];
    const V = {
      strong: ['Your PC can run a good coding model', `${rec ? rec.name : 'A model'} runs on your graphics card, so answers come quickly and your PC stays responsive.`],
      basic: ['Your PC can run small models, but be aware', `${esc(hw.gpuNote)} Small models are fine for simple pages and quick fixes, but they make more mistakes on bigger apps and each answer takes a while. For the best results, use a cloud AI (below).`],
      weak: ['Honestly: this PC is too weak for local AI', `With ${fmtGB(hw.ram)} of memory and no graphics card that can speed up AI, a model would answer very slowly and make your PC sluggish while it works. Use a cloud AI instead (below): it takes a minute to set up and runs on any PC.`],
    }[plan.verdict];
    const onLocal = /\/\/(127\.0\.0\.1|localhost):11434/.test(current.baseUrl || '') && current.chatModel;
    const list = plan.verdict === 'weak' && !showAll ? [] : plan.models;
    body.innerHTML = `
      <div class="hw">${chips.map(([k, v, tone, title]) => `<div class="chip ${tone}" title="${esc(title || '')}"><span>${k}</span><b>${esc(v)}</b></div>`).join('')}</div>
      <div class="where"><span>Models are stored in <code>${esc(hw.modelsDir || '')}</code></span><button class="link" data-models-folder ${busy ? 'disabled' : ''}>${plan.models.some((m) => m.rating === 'nodisk') ? 'Use another drive…' : 'Change…'}</button></div>
      <div class="where-st" id="moveSt" hidden></div>
      <div class="verdict ${plan.verdict}"><i></i><div><b>${V[0]}</b><p>${V[1]}</p></div></div>
      ${ollama.running ? `<div class="su-msg">Ollama ${esc(ollama.version || '')} is already running on this PC${ollama.models.length ? ` · ${ollama.models.length} model${ollama.models.length === 1 ? '' : 's'} downloaded` : ''}.${onLocal ? ` Glazecode uses <code>${esc(current.chatModel)}</code>.` : ''}</div>` : ''}
      <div class="models">${list.map((m) => {
        const [label, tone] = RATING[m.rating];
        const have = ollama.models.some((x) => x.id === m.id);
        return `<button class="model${m.id === chosen ? ' on' : ''}${usable(m) ? '' : ' off'}" data-model="${esc(m.id)}" ${usable(m) ? '' : 'disabled'}>
          <span class="radio"></span>
          <span class="m-main"><span class="m-name">${esc(m.name)}${m.recommended ? '<em>best for this PC</em>' : ''}</span><span class="m-good">${esc(m.good)}</span><span class="m-why">${esc(m.why)}</span></span>
          <span class="m-side"><span class="badge ${tone}">${label}</span><span class="m-size">${have ? 'downloaded' : fmtGB(m.download)}</span></span>
        </button>`;
      }).join('')}</div>
      ${plan.verdict === 'weak' ? `<button class="link" data-showall>${showAll ? 'Hide local models' : 'Show local models anyway'}</button>` : ''}
      ${list.length ? `<div class="su-go"><button class="btn primary big" data-setup ${chosen && !busy ? '' : 'disabled'}>${goLabel()}</button>
        <span class="fine">Uses Ollama, a free open-source app that runs the model in the background. You'll be asked before anything is downloaded.</span></div>` : ''}
      <div class="progress${lastResult ? ' on' : ''}" id="suProg">${lastResult}</div>`;
  }

  const usable = (m) => m.rating !== 'toobig' && m.rating !== 'nodisk';
  function goLabel() {
    const m = scanData && scanData.plan.models.find((x) => x.id === chosen);
    if (!m) return 'Download & connect';
    const have = scanData.ollama.models.some((x) => x.id === m.id);
    return have ? `Connect ${m.name}` : `Download & connect · ${fmtGB(m.download)}`;
  }

  let stagesSeen = [];
  function progress(m) {
    const box = $('#suProg');
    if (!box) return;
    const fresh = !stagesSeen.includes(m.stage);
    if (fresh) stagesSeen.push(m.stage);
    const pct = m.total ? Math.min(100, (m.done / m.total) * 100) : null;
    const numText = pct != null ? `${fmtGB(m.done / 1073741824)} of ${fmtGB(m.total / 1073741824)}` : '';
    if (!fresh && $('ol', box)) { // same step: update the numbers in place so the spinner keeps turning
      const cur = $('li.cur', box);
      let num = $('.num', cur);
      if (numText && !num) { num = document.createElement('span'); num.className = 'num'; cur.append(' ', num); }
      if (num) num.textContent = numText;
      const bar = $('.bar', box);
      bar.classList.toggle('indet', pct == null);
      $('span', bar).style.width = (pct == null ? 100 : pct.toFixed(1)) + '%';
      return;
    }
    box.className = 'progress on live';
    box.innerHTML = `<ol>${stagesSeen.map((s, i) => {
      const cur = i === stagesSeen.length - 1;
      return `<li class="${cur ? 'cur' : 'done'}${cur && fresh ? ' new' : ''}"><i></i>${esc(STAGES[s] || s)}${cur && numText ? ` <span class="num">${numText}</span>` : ''}</li>`;
    }).join('')}</ol>
      <div class="bar${pct == null ? ' indet' : ''}"><span></span></div>
      <button class="btn small" data-cancel>Stop</button>`;
    $('.bar span', box).style.width = (pct == null ? 100 : pct.toFixed(1)) + '%';
  }

  function setupDone(m) {
    busy = false;
    stagesSeen = [];
    lastResult = m.cancelled && !m.text ? '' : m.ok
      ? `<div class="done-big"><span class="tick"><svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg></span><div><b>All set.</b> ${esc(m.text)}<br><span class="fine">Open the chat and ask for something, like "make a website about my dog".</span></div></div>`
      : `<div class="su-msg ${m.cancelled ? '' : 'bad'}">${esc(m.text)}</div>`;
    if (scanData) renderScan();
    if (m.ok) send({ type: 'scan' });
  }

  // ---------- AI setup: cloud ----------
  function cloudRow(el) {
    el.className = 'row cloudrow';
    el.innerHTML = `
      <div class="su-head">
        <div class="su-icon"><svg viewBox="0 0 24 24"><path d="M7 18a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 9.5a4.25 4.25 0 0 1-.5 8.5H7z"/></svg></div>
        <div class="txt"><div class="label">Or use a cloud AI</div>
          <div class="desc">Best for older PCs and for the strongest models. Already pay for ChatGPT or have GitHub Copilot (free for students)? Use your plan. Otherwise pick a provider below: several have a free tier, and the rest charge per use (a small app usually costs cents).</div></div>
      </div>
      <div class="plan" id="plan"></div>
      <div class="clouds" id="clouds"></div>`;
    return el;
  }

  // Bundled brand marks (ai/src/brandicons.js, from the extension itself, not from the network).
  function logo(p) {
    const i = p.icon;
    if (!i) return '';
    if (typeof i === 'string') return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${esc(i)}"/></svg>`;
    if (i.svg) return `<svg viewBox="0 0 24 24" aria-hidden="true" class="color">${i.svg}</svg>`;
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="${esc(i.fg)}" fill-rule="evenodd" d="${esc(i.d)}"/></svg>`;
  }

  let planState = {};
  let copilotState = {};
  function renderPlan() {
    const box = $('#plan');
    if (!box) return;
    box.innerHTML = chatgptCard() + copilotCard();
    box.querySelectorAll('.mark').forEach((m) => m.style.setProperty('--c', m.dataset.c));
  }

  const extIcon = '<svg class="ext" viewBox="0 0 16 16"><path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5"/><path d="M11 9.5v3H3.5V5h3"/></svg>';
  function copilotCard() {
    const p = state.copilot || {};
    const st = copilotState;
    const busy = p.busy || st.busy;
    const gh = { icon: p.icon };
    let btns;
    if (busy) btns = '<button class="btn small" data-cop="cancel">Cancel</button>';
    else if (p.connected) btns = `<button class="btn small" data-cop="usage">See usage${extIcon}</button><button class="btn small${p.active ? '' : ' primary'}" data-cop="go">${p.active ? 'Change model' : 'Use it'}</button><button class="btn small" data-cop="off">Stop using</button>`;
    else btns = `<button class="btn small primary" data-cop="go">${p.installed ? 'Use GitHub Copilot' : `Set up Copilot (${p.sizeMB || 95} MB)`}</button>`;
    const text = p.connected
      ? 'Each message in Glazecode counts as one request on your Copilot plan. Suggestions while you type are off, so they don\'t use it up.'
      : 'Have Copilot? It\'s free for students with the GitHub Student Developer Pack. Glazecode downloads GitHub\'s official Copilot add-on once and signs in with your GitHub account.';
    return `<div class="cloud wide${p.active ? ' active' : ''}">
      <div class="c-top"><span class="mark${gh.icon ? ' logo' : ''}" data-c="#24292f">${logo(gh) || 'GH'}</span><div><b>GitHub Copilot</b>${p.active ? '<em>connected</em>' : p.connected ? '<em>ready</em>' : ''}<p>${text}</p></div></div>
      <div class="c-btns">${btns}</div>
      ${st.text || busy ? `<div class="c-st ${busy ? 'busy' : st.ok ? 'ok' : 'bad'}">${esc(st.text || 'Working…')}</div>` : ''}
    </div>`;
  }

  function chatgptCard() {
    const p = state.chatgpt || {};
    const openai = (state.cloud || []).find((c) => c.id === 'openai');
    const st = planState;
    const busy = p.busy || st.busy;
    let btns;
    if (busy) btns = '<button class="btn small" data-plan="cancel">Cancel</button>';
    else if (p.signedIn) btns = `<button class="btn small" data-plan="usage">See usage<svg class="ext" viewBox="0 0 16 16"><path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5"/><path d="M11 9.5v3H3.5V5h3"/></svg></button><button class="btn small${p.active ? '' : ' primary'}" data-plan="in">${p.active ? 'Change model' : 'Use it'}</button><button class="btn small" data-plan="out">Sign out</button>`;
    else btns = '<button class="btn small primary" data-plan="in">Continue with ChatGPT</button>';
    const who = p.signedIn ? `Signed in${p.email ? ` as ${esc(p.email)}` : ''}. Requests count toward your plan's limits, which are shared with ChatGPT and Codex.` : 'Have ChatGPT Plus, Pro, Business or Go? Sign in once and Glazecode uses your plan instead of an API key. You sign in on OpenAI\'s own page, so Glazecode never sees your password.';
    return `<div class="cloud wide${p.active ? ' active' : ''}">
      <div class="c-top"><span class="mark${openai && openai.icon ? ' logo' : ''}" data-c="${esc((openai && openai.icon && openai.icon.bg) || '#10a37f')}">${(openai && logo(openai)) || 'AI'}</span><div><b>Sign in with ChatGPT</b>${p.active ? '<em>connected</em>' : p.signedIn ? '<em>signed in</em>' : ''}<p>${who}</p></div></div>
      <div class="c-btns">${btns}</div>
      ${st.text || busy ? `<div class="c-st ${busy ? 'busy' : st.ok ? 'ok' : 'bad'}">${esc(st.text || (p.signedIn ? 'Asking which models your plan includes…' : 'Waiting for you to sign in in your browser…'))}</div>` : ''}
    </div>`;
  }

  const cloudState = new Map();
  function renderClouds() {
    const box = $('#clouds');
    if (!box || !state.cloud) return;
    let host = '';
    try { host = new URL(state.values.baseUrl).host; } catch { /* none */ }
    box.innerHTML = state.cloud.map((p) => {
      const st = cloudState.get(p.id) || {};
      const active = state.values.apiType !== 'chatgpt' && host && host === new URL(p.baseUrl).host;
      return `<div class="cloud${active ? ' active' : ''}">
        <div class="c-top"><span class="mark${p.icon ? ' logo' : ''}" data-c="${esc((p.icon && p.icon.bg) || p.color)}">${logo(p) || esc(p.mark)}</span><div><b>${esc(p.name)}</b>${active ? '<em>connected</em>' : ''}<p>${esc(p.note)}</p></div></div>
        <div class="c-btns"><button class="btn small" data-key="${esc(p.id)}">Get a key<svg class="ext" viewBox="0 0 16 16"><path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5"/><path d="M11 9.5v3H3.5V5h3"/></svg></button><button class="btn small ${active ? '' : 'primary'}" data-connect="${esc(p.id)}">${active ? 'Change' : 'Connect'}</button></div>
        ${st.text ? `<div class="c-st ${st.busy ? 'busy' : st.ok ? 'ok' : 'bad'}">${esc(st.text)}</div>` : ''}
      </div>`;
    }).join('');
    // inline style attributes are blocked by the page's security policy; set colours from script
    box.querySelectorAll('.mark').forEach((m) => m.style.setProperty('--c', m.dataset.c));
  }

  function renderSupport() {
    const row = $('#supportRow');
    const list = state.support || [];
    row.hidden = !list.length;
    $('#supportBtns').innerHTML = list.map((l) => `<button class="btn heart" data-support="${esc(l.id)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${esc(l.icon)}"/></svg>${esc(l.name)}</button>`).join('');
  }

  document.addEventListener('click', (e) => {
    const t = e.target;
    const sp = t.closest('[data-support]');
    if (sp) { press(sp); send({ type: 'support', id: sp.dataset.support }); }
    if (t.closest('[data-models-folder]')) { press(t.closest('[data-models-folder]')); send({ type: 'modelsFolder' }); }
    if (t.closest('[data-scan]')) { press(t.closest('[data-scan]')); scanning(); send({ type: 'scan' }); }
    const mb = t.closest('[data-model]');
    if (mb && !mb.disabled && !busy) { chosen = mb.dataset.model; document.querySelectorAll('.model').forEach((x) => x.classList.toggle('on', x === mb)); $('[data-setup]').textContent = goLabel(); }
    if (t.closest('[data-showall]')) { showAll = !showAll; renderScan(); }
    const go = t.closest('[data-setup]');
    if (go && !go.disabled && chosen) { press(go); busy = true; lastResult = ''; go.disabled = true; $('[data-scan]').disabled = true; stagesSeen = []; send({ type: 'localSetup', model: chosen }); }
    if (t.closest('[data-cancel]')) send({ type: 'localCancel' });
    const k = t.closest('[data-key]');
    if (k) { press(k); send({ type: 'cloudKeyPage', id: k.dataset.key }); }
    const c = t.closest('[data-connect]');
    if (c) { press(c); send({ type: 'cloudConnect', id: c.dataset.connect }); }
    const pl = t.closest('[data-plan]');
    if (pl) {
      press(pl);
      const act = pl.dataset.plan;
      if (act === 'in') { planState = { busy: true }; renderPlan(); }
      send({ type: { in: 'chatgptSignIn', out: 'chatgptSignOut', cancel: 'chatgptCancel', usage: 'chatgptUsage' }[act] });
    }
    const cp = t.closest('[data-cop]');
    if (cp) {
      press(cp);
      const act = cp.dataset.cop;
      if (act === 'go') { copilotState = { busy: true }; renderPlan(); }
      send({ type: { go: 'copilotConnect', off: 'copilotSignOut', cancel: 'copilotCancel', usage: 'copilotUsage' }[act] });
    }
  });

  // ---------- agents ----------
  const STARTERS = [
    ['Reviewer', 'ask', 'Review the code I show you for bugs, security problems and unclear parts. Point to the exact lines and suggest a fix for each. Say clearly when something is fine.'],
    ['Tester', 'agent', 'Write tests for the code I point to. Use the test framework the project already has; if there is none, pick the most common one for this stack and set it up. Cover edge cases.'],
    ['Website builder', 'agent', 'Build modern, responsive websites: semantic HTML, clean CSS, mobile first. Use good contrast, alt texts and real-looking content instead of lorem ipsum.'],
    ['Explainer', 'ask', 'Explain code simply, as if to a beginner. Use short examples and explain every technical word the first time you use it.'],
    ['Extension builder', 'agent', 'You build Glazecode extensions. A Glazecode extension is a normal editor extension (package.json + extension.js, no build step, no npm packages) with "glazecode.glazecode-ai" in extensionDependencies. In activate(), get the API with: const glaze = await vscode.extensions.getExtension("glazecode.glazecode-ai").activate(); then use glaze.registerAgent({ name, instructions, mode }) and glaze.registerCommand({ name, description, run(args, info) }) (run may return text, which is sent to the chat). Push every returned Disposable to context.subscriptions. Keep "glazecode" in keywords. When done, tell me to click Settings, Extensions, Install my extension.'],
  ];
  let agents = [];
  let agentsKey = '';
  let saveTimer;
  const saveAgents = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => send({ type: 'saveAgents', agents }), 350); };
  const modelChoices = () => (state.connections || []).flatMap((g) => g.models.map((id) => ({ id, server: g.baseUrl, label: `${id} · ${g.name}` })));

  function renderAgents(force) {
    const key = JSON.stringify(state.agents || []);
    if (!force && key === agentsKey) return; // don't redraw while typing
    agentsKey = key;
    agents = (state.agents || []).map((a) => ({ ...a }));
    const list = $('#agList');
    if (!list) return;
    list.innerHTML = agents.length ? '' : '<div class="ag-empty">No agents yet. Make one below: it only takes a name and a sentence.</div>';
    agents.forEach((a, i) => list.appendChild(agentCard(a, i)));
    const used = new Set(agents.map((a) => a.name.toLowerCase()));
    $('#agStarters').innerHTML = STARTERS.filter(([n]) => !used.has(n.toLowerCase())).map(([n], j) => `<button class="chip-btn" data-agstart="${j}">${esc(n)}</button>`).join('');
    $('#agStarters').querySelectorAll('[data-agstart]').forEach((b) => { const st = STARTERS.find(([n]) => n === b.textContent); b.onclick = () => addAgent(st[0], st[1], st[2]); });
  }

  function agentCard(a, i) {
    const card = document.createElement('div');
    card.className = 'ag';
    const opts = modelChoices();
    const cur = a.model ? `${a.server || ''}|${a.model}` : '';
    card.innerHTML = `
      <div class="ag-top">
        <input class="ag-name" type="text" maxlength="40" spellcheck="false" placeholder="Name">
        <div class="seg small ag-mode"><button data-m="agent">Agent</button><button data-m="ask">Ask</button></div>
        <select class="ag-model"><option value="">Uses the current model</option>${opts.map((o) => `<option value="${esc(o.server + '|' + o.id)}">${esc(o.label)}</option>`).join('')}${cur && !opts.some((o) => o.server + '|' + o.id === cur) ? `<option value="${esc(cur)}">${esc(a.model)}</option>` : ''}</select>
        <button class="ag-del" title="Delete this agent"><svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg></button>
      </div>
      <textarea class="ag-ins" rows="3" maxlength="8000" placeholder="What should it do? For example: Review my code for bugs and explain each fix."></textarea>`;
    const name = $('.ag-name', card);
    const ins = $('.ag-ins', card);
    name.value = a.name;
    ins.value = a.instructions || '';
    $('.ag-model', card).value = cur;
    const paintSeg = () => card.querySelectorAll('.ag-mode button').forEach((b) => b.classList.toggle('on', b.dataset.m === a.mode));
    paintSeg();
    name.addEventListener('input', () => { a.name = name.value; if (a.name.trim()) saveAgents(); });
    ins.addEventListener('input', () => { a.instructions = ins.value; saveAgents(); });
    card.querySelectorAll('.ag-mode button').forEach((b) => (b.onclick = () => { a.mode = b.dataset.m; paintSeg(); saveAgents(); }));
    $('.ag-model', card).onchange = (e) => {
      const v = e.target.value;
      if (!v) { delete a.model; delete a.server; } else { const k = v.indexOf('|'); a.server = v.slice(0, k); a.model = v.slice(k + 1); }
      saveAgents();
    };
    $('.ag-del', card).onclick = () => { agents.splice(i, 1); saveAgents(); state.agents = agents; renderAgents(true); };
    return card;
  }

  function addAgent(name, mode, instructions) {
    let n = name;
    for (let k = 2; agents.some((a) => a.name.toLowerCase() === n.toLowerCase()); k++) n = `${name} ${k}`;
    agents.push({ name: n, mode, instructions });
    state.agents = agents.map((a) => ({ ...a }));
    saveAgents();
    renderAgents(true);
    const last = $('#agList .ag:last-child .ag-name');
    if (last) { last.focus(); last.select(); }
  }

  const ROLES = [['planner', 'Planner', 'splits the request into steps'], ['builder', 'Builders', 'write the code, one step at a time'], ['reviewer', 'Reviewer', 'checks the result and fixes problems']];
  function renderTeam() {
    const grid = $('#teamGrid');
    if (!grid || grid.contains(document.activeElement)) return;
    const team = state.team || {};
    const opts = modelChoices();
    grid.innerHTML = ROLES.map(([id, name, what]) => {
      const r = team[id] || {};
      const cur = r.model ? `${r.server || ''}|${r.model}` : '';
      return `<div class="tr"><div><b>${name}</b><small>${what}</small></div><select data-role="${id}"><option value="">The model in use</option>${opts.map((o) => `<option value="${esc(o.server + '|' + o.id)}">${esc(o.label)}</option>`).join('')}${cur && !opts.some((o) => o.server + '|' + o.id === cur) ? `<option value="${esc(cur)}">${esc(r.model)}</option>` : ''}</select></div>`;
    }).join('') + `<div class="tr"><div><b>Final review</b><small>skip it to finish faster</small></div><div class="seg small"><button data-review="1">On</button><button data-review="0">Off</button></div></div>`;
    ROLES.forEach(([id]) => { const r = team[id] || {}; $(`[data-role="${id}"]`, grid).value = r.model ? `${r.server || ''}|${r.model}` : ''; });
    grid.querySelectorAll('[data-review]').forEach((b) => b.classList.toggle('on', (b.dataset.review === '1') === (team.review !== false)));
    const save = () => {
      const t = {};
      ROLES.forEach(([id]) => { const v = $(`[data-role="${id}"]`, grid).value; if (v) { const k = v.indexOf('|'); t[id] = { server: v.slice(0, k), model: v.slice(k + 1) }; } });
      t.review = $('[data-review="1"]', grid).classList.contains('on');
      state.team = t;
      send({ type: 'saveTeam', team: t });
    };
    grid.querySelectorAll('select').forEach((x) => (x.onchange = save));
    grid.querySelectorAll('[data-review]').forEach((b) => (b.onclick = () => { grid.querySelectorAll('[data-review]').forEach((x) => x.classList.toggle('on', x === b)); save(); }));
  }

  function renderConnections() {
    const box = $('#connList');
    if (!box) return;
    const list = state.connections || [];
    box.innerHTML = list.length ? list.map((g) => {
      let host = g.baseUrl;
      try { host = new URL(g.baseUrl).host; } catch { /* keep */ }
      return `<div class="conn${g.current ? ' on' : ''}"><i class="sw" data-c="${esc(g.color || '')}"></i><div class="ci"><b>${esc(g.name)}</b><small>${esc(host)} · ${g.models.length} model${g.models.length === 1 ? '' : 's'}${g.current ? ` · in use: ${esc(g.current)}` : ''}</small></div>${g.current ? '' : `<button class="btn small" data-forget="${esc(g.baseUrl)}">Remove</button>`}</div>`;
    }).join('') : '<div class="ag-empty">None yet.</div>';
    box.insertAdjacentHTML('beforeend', '<button class="btn small" data-connmore>+ Connect another</button>');
    box.querySelectorAll('.sw').forEach((x) => x.style.setProperty('--c', x.dataset.c || 'var(--accent)'));
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-agnew]')) addAgent('My agent', 'agent', '');
    const fg = e.target.closest('[data-forget]');
    if (fg) send({ type: 'forgetModel', baseUrl: fg.dataset.forget });
    if (e.target.closest('[data-connmore]')) send({ type: 'connectMore' });
  });

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type === 'scan') { scanData = m; renderScan(); }
    if (m.type === 'progress') progress(m);
    if (m.type === 'setupDone') setupDone(m);
    if (m.type === 'cloud') { cloudState.set(m.id, m.cancelled ? {} : m); renderClouds(); }
    if (m.type === 'chatgpt') { planState = m.cancelled ? {} : m; renderPlan(); }
    if (m.type === 'modelsMove') { const el = $('#moveSt'); if (el) { el.hidden = false; el.textContent = m.text; el.className = `where-st ${m.fraction < 0 ? 'bad' : m.fraction >= 1 ? 'ok' : 'busy'}`; } }
    if (m.type === 'copilot') { copilotState = m.cancelled ? {} : m; renderPlan(); }
    if (m.type === 'goto') { const s = document.getElementById('sec-' + m.id); if (s) s.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    if (m.type === 'state') { const firstAgents = !state.agents; state = m; paint(); renderPlan(); renderClouds(); renderSupport(); renderAgents(firstAgents); renderConnections(); renderTeam(); document.body.classList.add('ready'); }
    if (m.type === 'test') {
      const o = $('#testOut');
      o.className = 'test ' + (m.ok ? 'ok' : 'bad');
      o.textContent = m.text;
      $('.status .dot').className = 'dot ' + (m.ok ? 'ok' : 'bad');
    }
  });

  build();
  send({ type: 'ready' });
})();
