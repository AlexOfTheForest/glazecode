// Chat panel UI (runs inside the webview). No frameworks: easy to read and audit.
(function () {
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: (m) => window.__mockHost && window.__mockHost(m) };
  const send = (m) => vscode.postMessage(m);
  const $ = (sel, root = document) => root.querySelector(sel);
  const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const SUGGESTIONS = [
    ['Explain this code', 'Explain what this code does, step by step.'],
    ['Find bugs and edge cases', 'Review this code for bugs and edge cases.'],
    ['Write tests', 'Write unit tests for this code.'],
    ['Suggest a cleaner version', 'Suggest a cleaner refactor of this code.'],
  ];
  const ARROW_UP = '<svg viewBox="0 0 16 16"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg>';
  const STOP = '<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1"/></svg>';
  const ICON = {
    update: '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.25"/><path d="M8 11V5M5.5 7.5 8 5l2.5 2.5"/></svg>',
    agent: '<svg viewBox="0 0 16 16"><path d="M6 4.5 2.5 8 6 11.5M10 4.5 13.5 8 10 11.5"/></svg>',
    ask: '<svg viewBox="0 0 16 16"><path d="M2.5 3.5h11v7.2H7l-3 2.6v-2.6H2.5z"/></svg>',
    team: '<svg viewBox="0 0 16 16"><circle cx="5.5" cy="5.5" r="2"/><circle cx="11" cy="6" r="1.6"/><path d="M1.8 13c.5-2.2 1.9-3.4 3.7-3.4s3.2 1.2 3.7 3.4M9.6 9.8c.4-.2.9-.3 1.4-.3 1.5 0 2.6 1 3 2.9"/></svg>',
    custom: '<svg viewBox="0 0 16 16"><circle cx="8" cy="5.5" r="2.5"/><path d="M3.5 13.5c.6-2.5 2.4-3.8 4.5-3.8s3.9 1.3 4.5 3.8"/></svg>',
    wrench: '<svg viewBox="0 0 16 16"><path d="M10.4 2.7a3 3 0 0 0-3.7 3.8L2.8 10.4l2.8 2.8 3.9-3.9a3 3 0 0 0 3.8-3.7l-1.9 1.9-2-.6-.6-2z"/></svg>',
    cont: '<svg viewBox="0 0 16 16"><path d="M3 8h8.5M8.5 4.5 12 8l-3.5 3.5"/></svg>',
    done: '<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>',
    pause: '<svg viewBox="0 0 16 16"><path d="M6 4.5v7M10 4.5v7"/></svg>',
    caret: '<svg viewBox="0 0 16 16"><path d="M5 6.5l3 3 3-3"/></svg>',
    check: '<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>',
    plus: '<svg viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9"/></svg>',
    folder: '<svg viewBox="0 0 16 16"><path d="M2 4.5c0-.6.4-1 1-1h3.2l1.3 1.5H13c.6 0 1 .4 1 1V12c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1z"/></svg>',
    fresh: '<svg viewBox="0 0 16 16"><path d="M2 4.5c0-.6.4-1 1-1h3.2l1.3 1.5H13c.6 0 1 .4 1 1V12c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1zM8 7.3v3.6M6.2 9.1h3.6"/></svg>',
  };
  const COMMANDS = [
    ['/compact', 'Summarize this chat so the model has room again', 'focus (optional)'],
    ['/run', 'Run the program (Python, Rust, Go, C#, Java, C++ and more)', 'arguments (optional)'],
    ['/rules', 'Rules the AI always follows in this project'],
    ['/restore', 'Go back to how the project was before a request'],
    ['/memory', 'See or change what the AI remembers about this project'],
    ['/think', 'Deep thinking on or off: slower, better for hard problems'],
    ['/clear', 'Start a new chat'],
    ['/agent', 'Agent mode: builds and edits files'],
    ['/ask', 'Ask mode: answers only, never touches files'],
    ['/team', 'Team mode: plan, build, review'],
    ['/model', 'Pick another model'],
  ];
  let extCommands = [];

  const app = $('#app');
  app.innerHTML = `
    <div class="update" id="update" hidden>
      <span class="up-ico">${ICON.update}</span>
      <span class="up-text"><b id="upTitle"></b><span id="upSub"></span></span>
      <button class="link" id="upNotes">What's new</button>
      <button class="up-go" id="upGo">Update</button>
      <button class="up-x" id="upLater" title="Later (shows again next time you open Glazecode)">×</button>
    </div>
    <main id="scroll">
      <section class="empty" id="empty">
        <h1 id="emptyTitle">Ask about your code</h1>
        <ul class="suggest" id="suggest"></ul>
        <div class="recent" id="recent" hidden>
          <div class="recent-head"><span>Recent chats</span><button class="link" id="allChats">all chats</button></div>
          <ul id="recentList"></ul>
        </div>
      </section>
      <div id="messages"></div>
    </main>
    <footer class="composer-wrap">
      <div class="composer" id="composer">
        <div class="chips" id="chips"></div>
        <textarea id="input" rows="1" placeholder="Describe what to build, / for commands, @ for files"></textarea>
        <div class="row">
          <div class="pills">
            <button class="pill" id="modeBtn" title="Mode (Agent, Ask or one of your agents)"><span class="ico">${ICON.agent}</span><span class="lbl">Agent</span><span class="car">${ICON.caret}</span></button>
            <button class="pill model off" id="model" title="Model"><span class="dot"></span><span class="name">no model</span><span class="car">${ICON.caret}</span></button>
          </div>
          <button class="send" id="send" title="Send (Enter) · new line: Shift+Enter">${ARROW_UP}</button>
        </div>
      </div>
      <div class="menu" id="menu" role="listbox" hidden></div>
      <div class="under">
        <button class="pill proj" id="projBtn" title="Project folder"><span class="ico">${ICON.folder}</span><span class="lbl">New project</span><span class="car">${ICON.caret}</span></button>
        <div class="sentto" id="sentto"></div>
      </div>
    </footer>`;

  let updateVersion = null;
  $('#upGo').addEventListener('click', () => send({ type: 'update' }));
  $('#upNotes').addEventListener('click', () => send({ type: 'updateNotes' }));
  $('#upLater').addEventListener('click', () => send({ type: 'updateLater', version: updateVersion }));
  function showUpdate(m) {
    updateVersion = m.version;
    $('#update').hidden = !m.version;
    if (!m.version) return;
    $('#upTitle').textContent = m.busy ? 'Updating Glazecode…' : 'New version available';
    $('#upSub').textContent = m.busy ? `Downloading and checking ${m.version}` : `${m.version} · you have ${m.current || 'an older one'}`;
    $('#upGo').disabled = !!m.busy;
    $('#upGo').textContent = m.busy ? 'Updating…' : 'Update';
  }

  const input = $('#input');
  const sendBtn = $('#send');
  const messagesEl = $('#messages');
  const scroller = $('#scroll');
  let busy = false;
  let current = null; // {el, raw}
  const fstate = new Map(); // `${runId}|${path}` -> {status, added, removed, isNew}
  const answers = new Map(); // runId -> {el, raw}
  const blockPaths = new Map(); // runId -> Map(blockIndex -> path) for blocks the host matched to a file
  let modelName = '';
  let ctx = { editor: null, includeEditor: true, attachments: [] };

  for (const [label, prompt] of SUGGESTIONS) {
    const li = h('li');
    const b = h('button', '', `<span>${esc(label)}</span><span class="arrow">→</span>`);
    b.onclick = () => { input.value = prompt; submit(); };
    li.appendChild(b);
    $('#suggest').appendChild(li);
  }

  // ---------- markdown (small, safe subset) ----------
  function inline(text) {
    let t = esc(text);
    t = t.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    t = t.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/^#{1,6} (.*)$/gm, '<span class="hdr">$1</span>');
    t = t.replace(/^\s*[-*] (.*)$/gm, '<span class="li">$1</span>');
    t = t.replace(/^\s*(\d+)\. (.*)$/gm, '<span class="li num" data-n="$1">$2</span>');
    t = t.replace(/(<\/span>)\n/g, '$1'); // block-level spans already break the line
    return t.replace(/\n/g, '<br>');
  }
  function infoLabel(info) {
    const parts = info.trim().split(/\s+|:/).filter(Boolean);
    const file = parts.find((p, i) => (i > 0 || parts.length === 1) && /\.[\w]+$/.test(p) && !/=/.test(p));
    const titled = info.match(/(?:title|file|path|filename)\s*=\s*"?([^"\s]+)/i);
    const f = (titled && titled[1]) || file;
    return f ? `<span class="file">${esc(f)}</span>` : esc(parts[0] || 'text');
  }
  function filePathOf(info) {
    const parts = info.trim().split(/\s+|:/).filter(Boolean);
    const titled = info.match(/(?:title|file|path|filename)\s*=\s*"?([^"\s]+)/i);
    const f = (titled && titled[1]) || parts.find((p, i) => (i > 0 || parts.length === 1) && /\.[\w]+$/.test(p) && !/=/.test(p));
    if (!f) return '';
    const clean = f.replace(/\\/g, '/').replace(/^\.\//, '');
    return /^([a-zA-Z]:|\/)/.test(clean) || clean.split('/').includes('..') ? '' : clean;
  }
  const FILE_ICON = '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M4 1.5h5l3 3v10H4z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M9 1.5v3h3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  function fileChip(runId, p, code, open) {
    const st = fstate.get(`${runId}|${p}`);
    const lines = code ? code.replace(/\n$/, '').split('\n').length : 0;
    const status = st ? st.status : (open ? 'writing' : 'written');
    let stat = '';
    let acts = '';
    if (status === 'writing') stat = `<span class="spin"></span>writing · ${lines} line${lines === 1 ? '' : 's'}`;
    else if (status === 'written') stat = `${lines} lines`;
    else {
      stat = `<span class="add">+${st.added}</span>${st.removed ? `<span class="del">−${st.removed}</span>` : ""}${st.isNew ? '<span class="tag">new</span>' : ''}`;
      if (status === 'undone') stat = '<span class="tag">undone</span>';
      if (status === 'done') acts = '<button data-f="diff" title="Show changes side by side">diff</button><button data-f="undo" title="Undo this file">undo</button><button data-f="keep" title="Keep and clear the highlights">keep</button>';
      if (status === 'kept') acts = '<span class="tag ok">kept</span>';
    }
    return `<div class="fchip s-${status}" data-run="${runId || ''}" data-path="${esc(p)}"><span class="ic">${FILE_ICON}</span><button class="name" data-f="open" title="Open ${esc(p)}">${esc(p)}</button><span class="stat">${stat}</span><span class="facts">${acts}</span></div>`;
  }
  function codeBlock(lang, code, open) {
    // commands wait in their own card under the answer: here they're only shown, to read or copy
    if (/^remember$/i.test(String(lang).trim())) return ''; // shown as "Remembered: …" once it is saved
    if (/^run$/i.test(String(lang).trim())) return `<div class="code cmdsrc${open ? ' streaming' : ''}"><div class="bar"><span class="lang">commands</span><span class="acts"><button data-act="copy">copy</button></span></div><pre><code>${esc(code.replace(/\n$/, ''))}</code></pre></div>`;
    return `<div class="code${open ? ' streaming' : ''}"><div class="bar"><span class="lang">${infoLabel(lang)}</span>
      <span class="acts"><button data-act="copy">copy</button><button data-act="insert">insert</button><button data-act="apply" class="primary">apply</button></span></div>
      <pre><code>${esc(code.replace(/\n$/, ''))}</code></pre></div>`;
  }
  function render(md, runId) {
    let html = '';
    let rest = md;
    const think = md.match(/^\s*<think>([\s\S]*?)(<\/think>|$)/);
    if (think) {
      html += `<details class="think"><summary>${think[2] ? 'reasoning' : 'thinking…'}</summary><div>${inline(think[1].trim())}</div></details>`;
      rest = md.slice(think[0].length);
    }
    const parts = rest.split('```');
    const bp = blockPaths.get(runId) || new Map();
    parts.forEach((p, i) => {
      if (i % 2 === 1) {
        const nl = p.indexOf('\n');
        const lang = nl >= 0 ? p.slice(0, nl) : '';
        const body = nl >= 0 ? p.slice(nl + 1) : '';
        const fp = filePathOf(lang) || bp.get((i - 1) / 2);
        html += fp ? fileChip(runId, fp, body, i === parts.length - 1) : codeBlock(lang, body, i === parts.length - 1);
      } else if (p.trim()) {
        html += `<div class="prose">${inline(p.replace(/^\n+|\n+$/g, ''))}</div>`;
      }
    });
    return html;
  }

  function shortPath(p) { const parts = p.split(/[\\/]/); return parts.length > 3 ? '…/' + parts.slice(-2).join('/') : p; }

  // ---------- messages ----------
  function atBottom() { return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80; }
  function toBottom(force) { if (force || atBottom()) scroller.scrollTop = scroller.scrollHeight; }
  function setEmpty() { $('#empty').style.display = messagesEl.children.length ? 'none' : ''; }

  // ---------- commands the AI wants to run: each one waits for Run or Skip ----------
  const cmdCards = new Map();
  function showCommands(m) {
    const el = h('div', 'cmds', `<div class="ch">The AI wants to run ${m.items.length === 1 ? 'a command' : `${m.items.length} commands`} in <b>${esc(m.root)}</b></div>`);
    const rows = m.items.map((it) => {
      const r = h('div', 'cmd', `<div class="cl"><span class="cs"></span><code>${esc(it.cmd)}</code>${it.risky ? '<span class="warn" title="This command can delete work or reach outside the project. Read it before you run it.">careful</span>' : ''}${it.auto ? '<span class="auto" title="Runs without asking: commands are set to auto, or it starts with one you allowed (glazecode.agent.allowedCommands)">auto</span>' : ''}</div>${it.why ? `<div class="why">${esc(it.why)}</div>` : ''}<div class="ca"></div><pre class="co" hidden></pre>`);
      el.appendChild(r);
      return r;
    });
    messagesEl.appendChild(el); setEmpty(); toBottom(true);
    cmdCards.set(m.id, { el, rows, items: m.items });
  }
  function commandEvent(m) {
    const c = cmdCards.get(m.id);
    if (!c) return;
    const row = c.rows[m.index];
    const acts = row && $('.ca', row);
    const btn = (label, cls, msg, title) => { const b = h('button', cls, label); if (title) b.title = title; b.onclick = () => { acts.querySelectorAll('button').forEach((x) => { x.disabled = true; }); send({ ...msg, id: m.id }); }; acts.appendChild(b); };
    const left = row ? c.items.length - m.index : 0;
    if (m.type === 'cmdAsk') {
      acts.innerHTML = '';
      row.classList.add('ask');
      btn('Run', 'primary', { type: 'cmdRun' });
      if (left > 1) btn('Run all', '', { type: 'cmdRun', all: true }, 'Run this one and the rest one after another. Commands marked careful still wait for a click.');
      btn('Skip', '', { type: 'cmdSkip' });
      if (left > 1) btn('Skip all', '', { type: 'cmdSkip', rest: true });
      if (!c.items[m.index].risky) btn('Always allow', 'quiet', { type: 'cmdAlways' }, 'Run this and future commands without asking (you can change it back in Settings). Ones marked careful still wait for a click.');
      toBottom(true);
    } else if (m.type === 'cmdStart') {
      row.classList.remove('ask'); row.classList.add('running');
      $('.cs', row).innerHTML = '<span class="spin"></span>';
      acts.innerHTML = '';
      btn('Stop', '', { type: 'cmdStop' });
      $('.co', row).hidden = false;
    } else if (m.type === 'cmdData') {
      const out = $('.co', row);
      const stick = out.scrollHeight - out.scrollTop - out.clientHeight < 30;
      out.textContent = (out.textContent + m.text).slice(-30000);
      if (stick) out.scrollTop = out.scrollHeight;
      toBottom();
    } else if (m.type === 'cmdEnd') {
      row.classList.remove('ask', 'running');
      row.classList.add(m.skipped ? 'skipped' : m.ok ? 'ok' : 'err');
      $('.cs', row).innerHTML = '';
      acts.innerHTML = m.skipped ? `<span class="cn">${m.note ? `skipped: ${esc(m.note)}` : 'skipped'}</span>` : `<span class="cn">${m.ok ? 'done' : esc(m.text.replace(/^ran .* \((.*)\)$/, '$1'))}</span>`;
      const out = $('.co', row);
      if (!m.skipped && !out.textContent.trim()) out.hidden = true;
    } else if (m.type === 'cmdDone') {
      c.rows.forEach((r) => {
        if (r.classList.contains('ok') || r.classList.contains('err') || r.classList.contains('skipped')) return;
        r.classList.remove('ask', 'running'); r.classList.add('skipped');
        $('.ca', r).innerHTML = '<span class="cn">not run</span>';
        $('.cs', r).innerHTML = '';
      });
      cmdCards.delete(m.id);
    }
  }

  const pictureRow = (images) => (images && images.length ? `<div class="pics">${images.map((u) => (/^data:image\//.test(u) ? `<img class="pic" src="${esc(u)}" alt="attached picture" title="Click to enlarge">` : '')).join('')}</div>` : '');
  function addUser(text, labels, kind, errors, images, gone) {
    if (kind === 'repair' || kind === 'lookup' || kind === 'commands' || kind === 'look') {
      const el = h('div', 'msg resumed repair', `<details><summary><span class="gi">${kind === 'repair' ? ICON.wrench : ICON.cont}</span>${esc(text)}</summary><ul>${(errors || []).map((e) => `<li>${esc(e)}</li>`).join('')}</ul></details>`);
      messagesEl.appendChild(el); setEmpty(); toBottom(true); return;
    }
    if (kind === 'step') {
      const m = String(text).match(/^Step (\d+)\/(\d+) · ([\s\S]*)$/);
      const el = h('div', 'msg step', m ? `<span class="sn">step ${m[1]}<i>/${m[2]}</i></span><span class="st">${esc(m[3])}</span>` : esc(text));
      messagesEl.appendChild(el); setEmpty(); toBottom(true); return;
    }
    if (kind === 'review') {
      messagesEl.appendChild(h('div', 'msg step review', `<span class="sn">review</span><span class="st">${esc(text)}</span>`));
      setEmpty(); toBottom(true); return;
    }
    if (kind === 'continue') {
      messagesEl.appendChild(h('div', 'msg resumed', `<span class="gi">${ICON.cont}</span>${esc(text)}`));
      setEmpty(); toBottom(true); return;
    }
    const el = h('div', 'msg user');
    const chips = [...(labels || []), ...(gone && !(images && images.length) ? [`${gone} picture${gone === 1 ? '' : 's'}`] : [])].map((l) => `<span class="ctx">${esc(l)}</span>`).join('');
    el.innerHTML = `<div class="who">you${chips}</div>${pictureRow(images)}<div class="text">${inline(text)}</div>`;
    messagesEl.appendChild(el);
    setEmpty();
    toBottom(true);
  }
  // ---------- what the AI understood, and what it asks before it starts ----------
  function addUnderstood(lines) {
    if (!lines || !lines.length) return;
    const el = h('details', 'msg understood', `<summary>What I understood</summary><ul>${lines.map((l) => `<li>${inline(l)}</li>`).join('')}</ul>`);
    el.open = true;
    el.title = 'Not what you meant? Just write what is different.';
    // it belongs above the plan that is made from it
    if (planEl && planEl.isConnected && planEl.classList.contains('planning')) planEl.before(el); else messagesEl.appendChild(el);
    setEmpty(); toBottom(true);
  }
  function addAsk(questions) {
    for (const x of document.querySelectorAll('.askcard')) x.remove();
    const el = h('div', 'msg askcard', `<div class="who">before I start</div>${questions.map((q, i) => `<div class="aq" data-q="${i}"><div class="aqt">${esc(q.q)}</div><div class="aqo">${q.options.map((o) => `<button data-o="${esc(o)}">${esc(o)}</button>`).join('')}</div></div>`).join('')}<div class="aqf"><button class="primary" data-go disabled>Start</button><button data-decide title="The AI picks what fits best">Decide for me</button><span>or write your own answer below</span></div>`);
    const chosen = () => questions.map((q, i) => [q.q, ($(`.aq[data-q="${i}"] .on`, el) || { dataset: {} }).dataset.o]);
    const say = (text) => { el.querySelectorAll('button').forEach((b) => { b.disabled = true; }); send({ type: 'send', text }); };
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || busy) return;
      if (b.dataset.o != null) {
        b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        $('[data-go]', el).disabled = !chosen().some(([, o]) => o);
        if (questions.length === 1) say(b.dataset.o);
      } else if (b.dataset.decide != null) say('Decide for me.');
      else if (b.dataset.go != null) say(chosen().map(([q, o]) => `${q} ${o || 'You decide.'}`).join('\n'));
    });
    messagesEl.appendChild(el); setEmpty(); toBottom(true);
  }

  // ---------- plan card (step-by-step mode) ----------
  let planEl = null;
  const STEP_ICON = { done: 'done', paused: 'pause' };
  function planCard(live) {
    const el = h('div', 'plan' + (live ? ' planning' : ''), '<div class="plan-head"><span class="pt">planning the steps…</span><span class="pc"></span></div><div class="plan-live"></div><ol class="plan-steps"></ol><div class="plan-foot"></div>');
    messagesEl.appendChild(el); setEmpty(); toBottom(true);
    return el;
  }
  function renderPlan(el, p) {
    if (!el || !p) return;
    el.classList.remove('planning');
    el.dataset.state = p.state;
    const done = p.steps.filter((s) => s.status === 'done').length;
    const head = { running: 'building step by step', paused: 'plan paused', stopped: 'plan stopped', done: 'plan finished', planning: 'planning the steps…' }[p.state] || 'plan';
    $('.pt', el).textContent = head;
    $('.pc', el).textContent = p.steps.length ? `${done}/${p.steps.length}` : '';
    $('.plan-live', el).textContent = '';
    const ol = $('.plan-steps', el);
    if (ol.children.length !== p.steps.length) ol.innerHTML = '';
    p.steps.forEach((s, i) => {
      let li = ol.children[i];
      if (!li) {
        li = h('li', '', '<span class="pi"></span><span class="px"></span>');
        li.style.setProperty('--i', i);
        ol.appendChild(li);
      }
      const cls = 'ps ' + s.status;
      if (li.className !== cls) li.className = cls; // only a changed step animates
      $('.pi', li).innerHTML = STEP_ICON[s.status] ? ICON[STEP_ICON[s.status]] : '';
      $('.px', li).textContent = s.text;
      if (s.check) li.title = `Done when: ${s.check}`;
    });
    el.style.setProperty('--progress', p.steps.length ? done / p.steps.length : 0);
    const foot = $('.plan-foot', el);
    foot.innerHTML = p.state === 'paused'
      ? '<span>a step didn\'t finish, files written so far are kept</span><span class="ra"><button class="primary" data-plan="planContinue">Continue plan</button><button data-plan="planStop">Stop plan</button></span>'
      : p.state === 'running' ? '<button class="link" data-plan="planStop" title="Finish the current step, then stop">stop after this step</button>'
      : p.state === 'done' ? '<span class="ok">all steps done</span>' : '';
  }
  /** The lines under "What the user wants:" in a saved plan. */
  const understoodIn = (text) => ((String(text).match(/^What the user wants:\n([\s\S]*?)\n\nPlan:/) || [])[1] || '').split('\n').map((l) => l.replace(/^- /, '')).filter(Boolean);
  function planFromText(text) {
    return { state: 'stopped', steps: String(text).split('\n').map((l) => l.match(/^\s*\d+\.\s+(.+?)(?: \(done when: .*\))?$/)).filter(Boolean).map((m) => ({ text: m[1], status: 'todo' })) };
  }

  function addAssistant(text, done = true, runId) {
    const el = h('div', 'msg ai');
    el.innerHTML = `<div class="who">${esc(modelName || 'model')}</div><div class="content"></div><div class="meta"></div>`;
    messagesEl.appendChild(el);
    const cur = { el, raw: text || '', pending: false, runId };
    if (runId) answers.set(runId, cur);
    $('.content', el).innerHTML = text ? render(text, runId) : '<span class="cursor"></span>';
    if (!done) el.classList.add('live');
    setEmpty();
    toBottom(true);
    return cur;
  }
  function scheduleRender() {
    if (!current || current.pending) return;
    current.pending = true;
    requestAnimationFrame(() => {
      if (!current) return;
      current.pending = false;
      $('.content', current.el).innerHTML = render(current.raw, current.runId) + '<span class="cursor"></span>';
      toBottom();
    });
  }
  function addResume(el, reason) {
    for (const r of document.querySelectorAll('.resume')) r.remove();
    const bar = h('div', 'resume', `<span>answer ${reason ? `cut off (${esc(reason)})` : 'was interrupted'}, files written so far are kept</span><span class="ra"><button class="primary" data-resume="continue">Continue</button><button data-resume="retry">Try again</button></span>`);
    $('.meta', el).before(bar);
  }

  function rerender(runId) {
    const a = answers.get(runId);
    if (!a) return;
    if (a === current) return scheduleRender();
    $('.content', a.el).innerHTML = render(a.raw, runId);
  }

  function setBusy(b) {
    busy = b;
    sendBtn.classList.toggle('stop', b);
    sendBtn.title = b ? 'Stop' : 'Send';
    sendBtn.innerHTML = b ? STOP : ARROW_UP;
  }

  messagesEl.addEventListener('click', (e) => {
    if (e.target.classList.contains('pic')) { e.target.classList.toggle('big'); return; }
    const btn = e.target.closest('button[data-act]');
    if (btn) {
      const code = $('code', btn.closest('.code')).textContent;
      send({ type: btn.dataset.act, code });
      if (btn.dataset.act === 'copy') { btn.textContent = 'copied'; setTimeout(() => (btn.textContent = 'copy'), 1200); }
      return;
    }
    const fb = e.target.closest('[data-f]');
    if (fb) {
      const chip = fb.closest('.fchip');
      send({ type: 'file', act: fb.dataset.f, runId: Number(chip.dataset.run) || 0, path: chip.dataset.path });
      return;
    }
    const sb = e.target.closest('[data-sum]');
    if (sb) {
      const box = sb.closest('.agentsum');
      const runId = Number(box.dataset.run);
      if (sb.dataset.sum === 'undo') { sb.disabled = true; sb.textContent = 'undone'; }
      send({ type: { preview: 'preview', run: 'run', undo: 'undoAll', open: 'openFolder', reveal: 'reveal' }[sb.dataset.sum], runId, root: box.dataset.root });
      return;
    }
    const pb = e.target.closest('[data-plan]');
    if (pb) {
      if (pb.dataset.plan === 'planContinue' && busy) return;
      for (const r of document.querySelectorAll('.resume')) r.remove();
      send({ type: pb.dataset.plan });
      return;
    }
    const rb = e.target.closest('[data-resume]');
    if (rb) {
      if (busy) return;
      for (const r of document.querySelectorAll('.resume, [data-retry]')) r.remove();
      send({ type: rb.dataset.resume });
      return;
    }
    if (e.target.closest('[data-retry]')) { e.target.closest('[data-retry]').remove(); send({ type: 'retry' }); return; }
    if (e.target.closest('[data-log]')) send({ type: 'openLog' });
    if (e.target.closest('[data-configure]')) send({ type: 'configure' });
    if (e.target.closest('[data-setkey]')) send({ type: 'setKey' });
  });

  // ---------- pictures for the AI: pasted, dropped or picked ----------
  let pics = [];
  const MAX_PICS = 4;
  const picFile = h('input');
  picFile.type = 'file'; picFile.accept = 'image/*'; picFile.multiple = true; picFile.hidden = true;
  picFile.onchange = () => { addPictures(picFile.files); picFile.value = ''; };
  app.appendChild(picFile);
  /** Big pictures are made smaller first: models don't see more on a bigger one, and it costs more. */
  function smaller(file) {
    return new Promise((resolve) => {
      const r = new FileReader();
      r.onerror = () => resolve('');
      r.onload = () => {
        const img = new Image();
        img.onerror = () => resolve('');
        img.onload = () => {
          const k = Math.min(1, 1568 / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
          const g = c.getContext('2d');
          g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
          g.drawImage(img, 0, 0, c.width, c.height);
          const png = c.toDataURL('image/png'); // sharp text; a photo is much smaller as JPEG
          resolve(png.length < 1.5e6 ? png : c.toDataURL('image/jpeg', 0.88));
        };
        img.src = r.result;
      };
      r.readAsDataURL(file);
    });
  }
  async function addPictures(list) {
    for (const f of [...list].filter((x) => x && /^image\//.test(x.type))) {
      if (pics.length >= MAX_PICS) break;
      const u = await smaller(f);
      if (u) pics.push(u);
    }
    renderChips();
    input.focus();
  }
  input.addEventListener('paste', (e) => {
    const found = [...((e.clipboardData && e.clipboardData.files) || [])].filter((f) => /^image\//.test(f.type));
    if (found.length) { e.preventDefault(); addPictures(found); }
  });
  const dropZone = $('#composer');
  dropZone.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); dropZone.classList.add('drop'); } });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drop'));
  dropZone.addEventListener('drop', (e) => { dropZone.classList.remove('drop'); if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); addPictures(e.dataTransfer.files); } });

  // ---------- context chips ----------
  function renderChips() {
    const chips = $('#chips');
    chips.innerHTML = '';
    if (ctx.editor) {
      const c = h('button', `chip editor${ctx.includeEditor ? ' on' : ''}`, esc(ctx.editor));
      c.title = ctx.includeEditor ? 'Sent with your message. Click to leave it out.' : 'Not sent. Click to include it.';
      c.onclick = () => send({ type: 'toggleEditor', value: !ctx.includeEditor });
      chips.appendChild(c);
    }
    if (ctx.rules && ctx.rules.length) {
      const c = h('button', 'chip rules on', `rules · ${esc(ctx.rules.map((r) => r.split('/').pop()).join(', '))}`);
      c.title = `The AI follows this project's rules (${ctx.rules.join(', ')}). Click to open them.`;
      c.onclick = () => send({ type: 'rules' });
      chips.appendChild(c);
    }
    ctx.attachments.forEach((a, i) => {
      const c = h('span', 'chip on', `${esc(a)}<button class="x" title="Remove">×</button>`);
      $('.x', c).onclick = () => send({ type: 'removeAttachment', index: i });
      chips.appendChild(c);
    });
    pics.forEach((u, i) => {
      const c = h('span', 'chip on pic-chip', `<img src="${esc(u)}" alt="">picture<button class="x" title="Remove">×</button>`);
      $('.x', c).onclick = () => { pics.splice(i, 1); renderChips(); };
      chips.appendChild(c);
    });
    const add = h('button', 'chip add', '+ file');
    add.title = 'Attach files from the workspace';
    add.onclick = () => send({ type: 'attach' });
    chips.appendChild(add);
    const addPic = h('button', 'chip add', '+ picture');
    addPic.title = 'Show the AI a screenshot or a drawing. You can also paste one or drop it here.';
    addPic.onclick = () => picFile.click();
    chips.appendChild(addPic);
    $('#emptyTitle').textContent = ctx.editor && ctx.includeEditor ? `Ask about ${ctx.editor}` : 'Ask about your code';
  }

  // ---------- composer ----------
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 220) + 'px'; }
  function submit() {
    if (busy) { send({ type: 'stop' }); return; }
    const text = input.value.trim();
    const images = /^\//.test(text) ? [] : pics; // a command takes no pictures: they stay for the next message
    if (!text && !images.length) return;
    input.value = '';
    autosize();
    sendBtn.classList.remove('launch'); void sendBtn.offsetWidth; sendBtn.classList.add('launch');
    setTimeout(() => sendBtn.classList.remove('launch'), 420);
    send({ type: 'send', text, ...(images.length ? { images } : {}) });
    if (images.length) { pics = []; renderChips(); }
  }
  input.addEventListener('input', () => { autosize(); slashMenu(); mentionMenu(); });
  input.addEventListener('keydown', (e) => {
    if (!menuEl.hidden && menuKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
  sendBtn.onclick = submit;

  // ---------- pop-up menus: mode, model, / commands ----------
  const menuEl = $('#menu');
  let menuKind = '';
  let modes = { mode: 'agent', agents: [] };
  let modelGroups = null;
  let checking = false;

  function closeMenu() { menuEl.hidden = true; menuKind = ''; $('#modeBtn').classList.remove('open'); $('#model').classList.remove('open'); $('#projBtn').classList.remove('open'); }
  function openMenu(kind, html) {
    menuKind = kind;
    menuEl.innerHTML = html;
    menuEl.hidden = false;
    $('#modeBtn').classList.toggle('open', kind === 'mode');
    $('#model').classList.toggle('open', kind === 'model');
    $('#projBtn').classList.toggle('open', kind === 'proj');
    const cur = $('.it.cur', menuEl) || $('.it', menuEl);
    if (cur) setActive(cur);
  }
  function setActive(el) {
    menuEl.querySelectorAll('.it.act').forEach((x) => x.classList.remove('act'));
    el.classList.add('act');
    el.scrollIntoView({ block: 'nearest' });
  }
  function menuKey(e) {
    const items = [...menuEl.querySelectorAll('.it')];
    const i = items.indexOf($('.it.act', menuEl));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) setActive(items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]);
      return true;
    }
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); return true; }
    if ((e.key === 'Enter' || e.key === 'Tab') && i >= 0 && !e.shiftKey) {
      // Enter on a fully typed command with arguments sends it as it is
      if (menuKind === 'slash' && e.key === 'Enter' && /^\/\w+\s+\S/.test(input.value)) return false;
      e.preventDefault(); pick(items[i]); return true;
    }
    return false;
  }
  function pick(el) {
    const d = el.dataset;
    if (d.mode) { send({ type: 'setMode', id: d.mode }); closeMenu(); }
    else if (d.proj) { send({ type: 'openProject', root: d.proj }); closeMenu(); }
    else if (d.model) { send({ type: 'useModel', baseUrl: d.server, model: d.model }); closeMenu(); }
    else if (d.act) { send({ type: d.act }); closeMenu(); }
    else if (d.mention != null) {
      closeMenu();
      const caret = input.selectionStart;
      const ref = /\s/.test(d.mention) ? `@"${d.mention}${d.folder ? '/' : ''}"` : `@${d.mention}${d.folder ? '/' : ''}`;
      input.value = `${input.value.slice(0, mentionAt)}${ref} ${input.value.slice(caret)}`;
      const at = mentionAt + ref.length + 1;
      mentionAt = -1;
      input.focus(); input.setSelectionRange(at, at); autosize();
      return;
    }
    else if (d.cmd) {
      closeMenu();
      if (d.cmd === '/model') { input.value = ''; autosize(); showModels(); return; }
      if (d.arg) { input.value = d.cmd + ' '; input.focus(); autosize(); return; }
      input.value = ''; autosize();
      send({ type: 'send', text: d.cmd });
    }
    input.focus();
  }
  menuEl.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the text box
  menuEl.addEventListener('click', (e) => { const it = e.target.closest('.it'); if (it) pick(it); });
  menuEl.addEventListener('mousemove', (e) => { const it = e.target.closest('.it'); if (it && !it.classList.contains('act')) setActive(it); });
  document.addEventListener('mousedown', (e) => { if (!menuEl.hidden && !e.target.closest('#menu, .pill')) closeMenu(); });

  const item = (attrs, icon, title, desc, cur, tag) => `<div class="it${cur ? ' cur' : ''}" ${attrs}><span class="ico">${icon}</span><span class="tx"><b>${esc(title)}</b>${desc ? `<small>${esc(desc)}</small>` : ''}</span>${tag ? `<span class="tag">${esc(tag)}</span>` : ''}<span class="ck">${cur ? ICON.check : ''}</span></div>`;

  function showModes() {
    const m = modes.mode;
    let html = '<div class="mh">Mode</div>'
      + item('data-mode="agent"', ICON.agent, 'Agent', 'Builds and edits files in your project', m === 'agent')
      + item('data-mode="ask"', ICON.ask, 'Ask', 'Answers and explains, never touches files', m === 'ask')
      + item('data-mode="team"', ICON.team, 'Team', 'A planner, builders and a reviewer work on it together', m === 'team');
    if (modes.agents.length) {
      html += '<div class="mh">Your agents</div>' + modes.agents.map((a) => item(`data-mode="${esc(a.id)}"`, ICON.custom, a.name, a.desc, m === a.id, a.base === 'ask' ? 'ask' : a.model || (a.from ? 'extension' : ''))).join('');
    }
    html += `<div class="sep"></div>` + item('data-act="manageAgents"', ICON.plus, modes.agents.length ? 'Create or edit agents…' : 'Create your own agent…', 'Give it a name, instructions and a model');
    openMenu('mode', html);
  }

  let project = { current: null, recent: [] };
  function showProjects() {
    const cur = project.current;
    let html = '<div class="mh">Project</div>'
      + (cur ? item(`data-proj="${esc(cur.path)}"`, ICON.folder, cur.name, shortPath(cur.path), true) : '')
      + item('data-act="scratch"', ICON.fresh, 'Start from scratch', 'A new, empty folder for what you ask next', !cur)
      + item('data-act="pickFolder"', ICON.folder, 'Open a folder…', 'Work on a project that is already on this PC');
    if (project.recent.length) html += '<div class="mh">Recent projects</div>' + project.recent.map((p) => item(`data-proj="${esc(p.path)}"`, ICON.folder, p.name, shortPath(p.path))).join('');
    openMenu('proj', html);
  }
  function paintProject() {
    const btn = $('#projBtn');
    const cur = project.current;
    $('.lbl', btn).textContent = cur ? cur.name : 'New project';
    btn.title = cur ? `Project: ${cur.path}` : 'Your next request starts a new project folder';
    btn.classList.toggle('fresh', !cur);
  }

  function showModels() {
    checking = true;
    if (!modelGroups) { openMenu('model', '<div class="mh">Models</div><div class="wait"><span class="spin"></span>loading…</div>'); }
    else renderModels();
    send({ type: 'models' });
  }
  function renderModels() {
    let html = '';
    for (const g of modelGroups) {
      let host = g.baseUrl;
      try { host = new URL(g.baseUrl).host; } catch { /* keep */ }
      html += `<div class="mh"><i class="sw" data-c="${esc(g.color || '')}"></i>${esc(g.name)}<span>${esc(host)}</span></div>`;
      html += g.models.map((id) => item(`data-model="${esc(id)}" data-server="${esc(g.baseUrl)}"`, '', id, id === 'best-free-auto' ? 'Always the best free model, switches by itself' : '', g.current === id)).join('') || '<div class="wait">no models found</div>';
    }
    if (checking) html += '<div class="wait"><span class="spin"></span>asking your servers which models they have…</div>';
    html += '<div class="sep"></div>' + item('data-act="connectMore"', ICON.plus, 'Connect another model…', 'On this PC, or a cloud subscription');
    openMenu('model', html);
    menuEl.querySelectorAll('.sw').forEach((x) => x.style.setProperty('--c', x.dataset.c || 'var(--accent)'));
  }

  // @ picks a file or folder of the project; its contents go along with the message
  let mentionSeq = 0;
  let mentionAt = -1;
  function mentionMenu() {
    const caret = input.selectionStart;
    const m = input.value.slice(0, caret).match(/(^|[\s(])@([^\s@"]*)$/);
    if (!m) { mentionAt = -1; if (menuKind === 'mention') closeMenu(); return; }
    mentionAt = caret - m[2].length - 1;
    send({ type: 'mentionQuery', q: m[2], seq: ++mentionSeq });
  }
  function showMentions(m) {
    if (m.seq !== mentionSeq || mentionAt < 0) return;
    if (!m.items.length) { if (menuKind === 'mention') closeMenu(); return; }
    openMenu('mention', '<div class="mh">Files and folders</div>' + m.items.map((it) => {
      const parts = it.rel.split('/');
      const name = parts.pop();
      return `<div class="it" data-mention="${esc(it.rel)}"${it.folder ? ' data-folder="1"' : ''}><span class="ico sl">${it.folder ? '▸' : '@'}</span><span class="tx"><b>${esc(name)}${it.folder ? '/' : ''}</b><small>${esc(parts.join('/') || 'project')}</small></span><span class="ck"></span></div>`;
    }).join(''));
  }

  function slashMenu() {
    const v = input.value;
    const m = v.match(/^\/(\w*)$/);
    if (!m) { if (menuKind === 'slash') closeMenu(); return; }
    const all = [...COMMANDS, ...extCommands.map((c) => [`/${c.name}`, c.description || 'From an extension', c.arg])];
    const list = all.filter(([c]) => c.startsWith('/' + m[1].toLowerCase()));
    if (!list.length) { closeMenu(); return; }
    openMenu('slash', '<div class="mh">Commands</div>' + list.map(([c, d, arg]) =>
      `<div class="it" data-cmd="${esc(c)}"${arg ? ' data-arg="1"' : ''}><span class="ico sl">/</span><span class="tx"><b>${c.slice(1)}${arg ? ` <i>${esc(arg)}</i>` : ''}</b><small>${esc(d)}</small></span><span class="ck"></span></div>`).join(''));
  }

  $('#modeBtn').onclick = () => (menuKind === 'mode' ? closeMenu() : showModes());
  $('#projBtn').onclick = () => { if (menuKind === 'proj') closeMenu(); else { showProjects(); send({ type: 'projects' }); } };
  $('#model').onclick = () => { if (!modelName) { send({ type: 'configure' }); return; } if (menuKind === 'model') closeMenu(); else showModels(); };

  function paintMode() {
    const id = modes.mode;
    const a = modes.agents.find((x) => x.id === id);
    const btn = $('#modeBtn');
    $('.ico', btn).innerHTML = a ? ICON.custom : id === 'ask' ? ICON.ask : id === 'team' ? ICON.team : ICON.agent;
    $('.lbl', btn).textContent = a ? a.name : id === 'ask' ? 'Ask' : id === 'team' ? 'Team' : 'Agent';
    btn.classList.toggle('team', id === 'team');
    btn.classList.toggle('ask', !a && id === 'ask');
    btn.classList.toggle('own', !!a);
    input.placeholder = (a ? a.base === 'ask' : id === 'ask') ? 'Ask a question, / for commands, @ for files' : 'Describe what to build, / for commands, @ for files';
  }

  // ---------- host messages ----------
  window.addEventListener('message', ({ data: m }) => {
    switch (m.type) {
      case 'model': {
        modelName = m.model || '';
        const btn = $('#model');
        btn.classList.toggle('off', !m.model);
        $('.name', btn).textContent = m.model || 'connect a model';
        btn.title = m.model ? `${m.model} on ${m.host}. Click to switch.` : 'Connect a model';
        if (menuKind === 'model') send({ type: 'models' });
        const st = $('#sentto');
        st.innerHTML = m.model ? `${m.deep ? '<b class="deep" title="Deep thinking is on. Type /think to turn it off.">deep thinking</b> · ' : ''}sent only to ${esc(m.host)} · <a data-log>log</a>` : '';
        const a = $('a', st); if (a) a.onclick = () => send({ type: 'openLog' });
        break;
      }
      case 'context': ctx = m; renderChips(); break;
      case 'modes': modes = { mode: m.mode, agents: m.agents || [] }; extCommands = m.commands || []; paintMode(); if (menuKind === 'mode') showModes(); break;
      case 'models':
        modelGroups = m.groups || [];
        checking = !m.final;
        if (menuKind === 'model') renderModels();
        break;
      case 'compacting': {
        setBusy(m.on);
        const old = $('#compacting'); if (old) old.remove();
        if (m.on) { const n = h('div', 'msg notice', '<div class="text"><span class="spin"></span>Compacting the chat into a summary…</div>'); n.id = 'compacting'; messagesEl.appendChild(n); setEmpty(); toBottom(true); }
        break;
      }
      case 'history':
        messagesEl.innerHTML = '';
        m.items.forEach((it, i) => {
          if (it.kind === 'summary-ack') return;
          if (it.kind === 'summary') {
            messagesEl.appendChild(h('div', 'msg summary', `<details><summary><span>chat compacted</span><i>the model now reads this summary instead of the messages above</i></summary><div class="prose">${inline(it.text).replace(/\n/g, '<br>')}</div></details>`));
            return;
          }
          const before = messagesEl.children.length;
          if (it.role === 'user') addUser(it.text, it.contextLabels, it.kind, it.errors, it.images, it.pictures);
          else if (it.kind === 'plan') { addUnderstood(understoodIn(it.text)); planEl = planCard(false); renderPlan(planEl, planFromText(it.text)); $('.pt', planEl).textContent = 'plan'; }
          else { const a = addAssistant(it.text); if (it.interrupted && i === m.items.length - 1) addResume(a.el, ''); }
          if (it.compacted) [...messagesEl.children].slice(before).forEach((x) => x.classList.add('old'));
        });
        if (m.items.length && m.items[m.items.length - 1].role === 'user') {
          messagesEl.appendChild(h('div', 'resume', '<span>this message has no answer yet (the request was interrupted)</span><span class="ra"><button class="primary" data-resume="retry">Try again</button></span>'));
        }
        setEmpty();
        break;
      case 'user': addUser(m.text, m.contextLabels, m.kind, m.errors, m.images); break;
      case 'understood': addUnderstood(m.lines); break;
      case 'ask': setBusy(false); addAsk(m.questions || []); break;
      case 'looked': {
        const a = answers.get(m.runId);
        const el = h('div', 'looked', pictureRow(m.shots.map((s) => s.url)));
        el.querySelectorAll('.pic').forEach((p, i) => { p.alt = `the page on a ${m.shots[i].label}`; p.title = `How it looks on a ${m.shots[i].label}. Click to enlarge.`; });
        if (a) { const old = $('.looked', a.el); if (old) old.remove(); $('.meta', a.el).before(el); } else messagesEl.appendChild(el);
        toBottom(true);
        break;
      }
      case 'commands': showCommands(m); break;
      case 'mentionList': showMentions(m); break;
      case 'cmdAsk': case 'cmdStart': case 'cmdData': case 'cmdEnd': case 'cmdDone': commandEvent(m); break;
      case 'start': {
        current = addAssistant('', false, m.runId);
        if (m.who) { const w = $('.who', current.el); w.textContent = m.who; w.classList.add('role'); }
        setBusy(true);
        const cur = current;
        cur.t0 = Date.now();
        const tick = () => {
          if (current !== cur) return;
          const s = Math.round((Date.now() - cur.t0) / 1000);
          const text = cur.raw.replace(/^\s*<think>[\s\S]*?(<\/think>|$)/, '');
          const meta = $('.meta', cur.el);
          if (!cur.raw) meta.textContent = `waiting for ${cur.model || modelName || 'the model'}… ${s}s${s > 30 ? ' (slow server: still working)' : ''}`;
          else if (!text) meta.textContent = `thinking… ${s}s`;
          else {
            const ws = (Date.now() - (cur.tFirst || cur.t0)) / 1000;
            meta.textContent = `${text.length.toLocaleString()} chars · ${ws > 1 ? Math.round(text.length / ws) : '…'}/s · ${s}s`;
          }
        };
        cur.timer = setInterval(tick, 1000);
        tick();
        break;
      }
      case 'answering': if (current) { current.model = m.model; $('.who', current.el).textContent = m.who || m.model; } break; // which free model answers
      case 'delta': if (current) { if (!current.tFirst && !/^\s*<think>/.test(current.raw + m.text)) current.tFirst = Date.now(); current.raw += m.text; scheduleRender(); } break;
      case 'done':
        if (current) clearInterval(current.timer);
        if (current) {
          $('.content', current.el).innerHTML = current.raw ? render(current.raw, current.runId) : '<div class="prose muted">(no answer)</div>';
          current.el.classList.remove('live');
          if (m.interrupted) addResume(current.el, m.reason);
          $('.meta', current.el).innerHTML = `${(m.ms / 1000).toFixed(1)}s${m.stopped ? ' · stopped' : ''}${m.requestId ? ` · <a data-log>request #${Number(m.requestId) || ''}</a>` : ''}`;
        }
        current = null; setBusy(false); toBottom();
        break;
      case 'project': {
        if (m.root) {
          const a = current || answers.get(m.runId);
          if (a) $('.content', a.el).before(h('div', 'proj', `new project · <span>${esc(shortPath(m.root))}</span>`));
          break;
        }
        project = { current: m.current || null, recent: m.recent || [] };
        paintProject();
        if (menuKind === 'proj') showProjects();
        break;
      }
      case 'fileStart':
        if (Number.isInteger(m.block)) { const bp = blockPaths.get(m.runId) || new Map(); bp.set(m.block, String(m.path)); blockPaths.set(m.runId, bp); }
        fstate.set(`${m.runId}|${m.path}`, { status: 'writing' }); rerender(m.runId); break;
      case 'repairFailed': {
        const a = answers.get(m.runId);
        if (!a) break;
        for (const r of document.querySelectorAll('.resume')) r.remove();
        const bar = h('div', 'resume', `<span>the AI couldn't fix every error yet</span><span class="ra"><button class="primary" data-resume="repair">Repair again</button></span>`);
        $('.meta', a.el).before(bar);
        toBottom(true);
        break;
      }
      case 'runFailed': {
        const a = answers.get(m.runId);
        for (const r of document.querySelectorAll('.resume')) r.remove();
        const bar = h('div', 'resume', `<span>${esc(m.text || 'the program stopped with an error')}</span><span class="ra"><button class="primary" data-resume="repair">Fix it</button></span>`);
        if (a) $('.meta', a.el).before(bar);
        else { messagesEl.appendChild(bar); setEmpty(); }
        toBottom(true);
        break;
      }
      case 'fileDone': fstate.set(`${m.runId}|${m.path}`, { status: 'done', added: m.added, removed: m.removed, isNew: m.isNew }); rerender(m.runId); break;
      case 'fileState': {
        const k = `${m.runId}|${m.path}`;
        fstate.set(k, { ...(fstate.get(k) || {}), status: m.status });
        rerender(m.runId);
        break;
      }
      case 'devStatus': {
        const a = answers.get(m.runId);
        if (!a && m.key !== 'run') break;
        const k = m.key || 'dev';
        // /run has no answer to sit under: its line goes at the end of the chat, one at a time
        let line = a ? $(`.devline[data-k="${k}"]`, a.el) : $('#messages > .devline.solo:last-child');
        if (!line) { line = h('div', 'devline'); line.dataset.k = k; if (a) $('.meta', a.el).before(line); else { line.classList.add('solo'); messagesEl.appendChild(line); setEmpty(); } }
        line.className = `devline${a ? '' : ' solo'}${m.ok ? ' ok' : ''}${m.error ? ' err' : ''}`;
        line.innerHTML = `${m.ok || m.error ? '' : '<span class="spin"></span>'}<span>${esc(m.text)}</span>`;
        toBottom();
        break;
      }
      case 'agentDone': {
        const a = answers.get(m.runId);
        if (!a) break;
        // files the model didn't label get chips here too
        const add = m.files.reduce((s, f) => s + f.added, 0);
        const del = m.files.reduce((s, f) => s + f.removed, 0);
        for (const f of m.files) if (!fstate.has(`${m.runId}|${f.path}`)) fstate.set(`${m.runId}|${f.path}`, { status: 'done', added: f.added, removed: f.removed, isNew: f.isNew });
        const unlabeled = m.files.filter((f) => !a.raw.includes(f.path));
        const box = h('div', 'agentsum');
        box.dataset.run = m.runId;
        box.dataset.root = m.root || '';
        box.innerHTML = `${unlabeled.map((f) => fileChip(m.runId, f.path, '', false)).join('')}
          <div class="sumrow"><span>${m.files.length} file${m.files.length === 1 ? '' : 's'} changed <span class="add">+${add}</span><span class="del">−${del}</span>${m.ops ? ` · ${m.ops} moved or deleted` : ''}</span>
          <span class="sacts">${m.run ? `<button class="primary" data-sum="run" title="Run the ${esc(m.run)} program in a terminal tab">run</button>` : m.files.some((f) => /\.html?$/i.test(f.path)) ? '<button data-sum="preview">preview</button>' : ''}<button data-sum="undo">undo all</button>${m.inWorkspace ? '' : '<button data-sum="reveal" title="Show the folder in Explorer">folder</button>'}</span></div>`;
        $('.meta', a.el).before(box);
        toBottom(true);
        break;
      }
      case 'error': {
        if (current) clearInterval(current.timer);
        if (current && !current.raw) { current.el.remove(); current = null; }
        const el = h('div', 'msg error', `<div class="who">error</div><div class="text">${inline(m.message)}</div>${m.configure ? '<button class="link" data-configure>Connect a model →</button>' : ''}${m.setKey ? '<button class="link" data-setkey>Set API key →</button>' : ''}${m.signIn ? `<button class="link" data-setkey>${esc(String(m.signIn))} →</button>` : ''}${m.retry ? '<button class="link" data-retry>Try again →</button>' : ''}`);
        messagesEl.appendChild(el);
        setBusy(false); setEmpty(); toBottom(true);
        break;
      }
      case 'retrying': {
        if (current) { clearInterval(current.timer); current.el.remove(); current = null; }
        const el = h('div', 'msg notice warn', `<div class="text">${inline(m.text)}</div>`);
        el.title = m.detail || '';
        messagesEl.appendChild(el);
        setBusy(true); toBottom(true);
        break;
      }
      case 'notice': {
        const n = h('div', 'msg notice', `<div class="text">${inline(m.text)}</div>`);
        // a website's design brief: its colours as swatches, so it's clear this site got a look of its own
        if (m.design && m.design.colours) {
          const hex = (c) => (/^#[0-9a-f]{3,8}$/i.test(c) ? c : 'transparent');
          const c = m.design.colours;
          const roles = [['background', c.background], ['text', c.text], ['primary', c.primary], ['accent', c.accent], ['surface', c.surface]];
          const parts = m.design.sections && m.design.sections.length ? `<span class="parts">${m.design.sections.map((s) => esc(String(s))).join(' · ')}</span>` : '';
          n.querySelector('.text').appendChild(h('div', 'swatches', roles.map(([r, v]) => `<span class="sw" style="background:${hex(v)}" title="${esc(r)} ${esc(String(v))}"></span>`).join('') + parts));
        }
        messagesEl.appendChild(n);
        toBottom(true);
        break;
      }
      case 'prefill': input.value = m.text || ''; autosize(); input.focus(); input.setSelectionRange(input.value.length, input.value.length); break;
      case 'cleared': messagesEl.innerHTML = ''; current = null; setBusy(false); setEmpty(); break;
      case 'focus': input.focus(); break;
      case 'planStart': planEl = planCard(true); setBusy(true); break;
      case 'planBy': if (planEl) { const pt = $('.pt', planEl); if (pt) pt.textContent = m.who; } break;
      case 'planDelta': if (planEl) { $('.plan-live', planEl).textContent = m.text.replace(/^\s+/, ''); toBottom(); } break;
      case 'planCancel':
        if (planEl && planEl.classList.contains('planning')) planEl.remove();
        planEl = null; setBusy(false);
        if (m.note) messagesEl.appendChild(h('div', 'msg notice', `<div class="text">${inline(m.note)}</div>`));
        break;
      case 'plan': {
        if (!m.plan) break;
        if (!planEl || !planEl.isConnected) planEl = [...messagesEl.querySelectorAll('.plan')].pop() || planCard(false);
        renderPlan(planEl, m.plan);
        if (m.plan.state !== 'running') setBusy(false);
        break;
      }
      case 'update': showUpdate(m); break;
      case 'recent': {
        const list = $('#recentList');
        list.innerHTML = '';
        for (const it of m.items) {
          const b = h('button', 'recent-item', '');
          b.appendChild(h('span', 'rt', esc(it.title)));
          b.appendChild(h('span', 'rm', esc([it.project, it.when].filter(Boolean).join(' · '))));
          b.addEventListener('click', () => send({ type: 'openChat', id: it.id }));
          const li = document.createElement('li'); li.appendChild(b); list.appendChild(li);
        }
        $('#recent').hidden = !m.items.length;
        break;
      }
    }
  });

  $('#allChats').addEventListener('click', () => send({ type: 'chats' }));
  renderChips();
  send({ type: 'ready' });
  input.focus();
})();
