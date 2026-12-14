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

  const app = $('#app');
  app.innerHTML = `
    <header class="top">
      <button class="model" id="model" title="Switch model"><span class="dot"></span><span class="name">no model</span><span class="host"></span></button>
    </header>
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
        <textarea id="input" rows="1" placeholder="Ask, or describe a change"></textarea>
        <div class="row">
          <span class="hint"><kbd>Enter</kbd> send <kbd>Shift+Enter</kbd> new line</span>
          <button class="send" id="send" title="Send">${ARROW_UP}</button>
        </div>
      </div>
      <div class="sentto" id="sentto"></div>
    </footer>`;

  const input = $('#input');
  const sendBtn = $('#send');
  const messagesEl = $('#messages');
  const scroller = $('#scroll');
  let busy = false;
  let current = null; // {el, raw}
  const fstate = new Map(); // `${runId}|${path}` -> {status, added, removed, isNew}
  const answers = new Map(); // runId -> {el, raw}
  const blockPaths = new Map(); // runId -> {blockIndex: path} for blocks the host matched to a file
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
    const bp = blockPaths.get(runId) || {};
    parts.forEach((p, i) => {
      if (i % 2 === 1) {
        const nl = p.indexOf('\n');
        const lang = nl >= 0 ? p.slice(0, nl) : '';
        const body = nl >= 0 ? p.slice(nl + 1) : '';
        const fp = filePathOf(lang) || bp[(i - 1) / 2];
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

  function addUser(text, labels, kind, errors) {
    if (kind === 'repair') {
      const el = h('div', 'msg resumed repair', `<details><summary>⚒ ${esc(text)}</summary><ul>${(errors || []).map((e) => `<li>${esc(e)}</li>`).join('')}</ul></details>`);
      messagesEl.appendChild(el); setEmpty(); toBottom(true); return;
    }
    if (kind === 'step') {
      const m = String(text).match(/^Step (\d+)\/(\d+) · ([\s\S]*)$/);
      const el = h('div', 'msg step', m ? `<span class="sn">step ${m[1]}<i>/${m[2]}</i></span><span class="st">${esc(m[3])}</span>` : esc(text));
      messagesEl.appendChild(el); setEmpty(); toBottom(true); return;
    }
    if (kind === 'continue') {
      messagesEl.appendChild(h('div', 'msg resumed', `↻ ${esc(text)}`));
      setEmpty(); toBottom(true); return;
    }
    const el = h('div', 'msg user');
    const chips = (labels || []).map((l) => `<span class="ctx">${esc(l)}</span>`).join('');
    el.innerHTML = `<div class="who">you${chips}</div><div class="text">${inline(text)}</div>`;
    messagesEl.appendChild(el);
    setEmpty();
    toBottom(true);
  }
  // ---------- plan card (step-by-step mode) ----------
  let planEl = null;
  const STEP_ICON = { done: '✓', active: '', paused: '‖', todo: '' };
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
      $('.pi', li).textContent = STEP_ICON[s.status] || '';
      $('.px', li).textContent = s.text;
    });
    el.style.setProperty('--progress', p.steps.length ? done / p.steps.length : 0);
    const foot = $('.plan-foot', el);
    foot.innerHTML = p.state === 'paused'
      ? '<span>a step didn\'t finish, files written so far are kept</span><span class="ra"><button class="primary" data-plan="planContinue">Continue plan</button><button data-plan="planStop">Stop plan</button></span>'
      : p.state === 'running' ? '<button class="link" data-plan="planStop" title="Finish the current step, then stop">stop after this step</button>'
      : p.state === 'done' ? '<span class="ok">all steps done</span>' : '';
  }
  function planFromText(text) {
    return { state: 'stopped', steps: String(text).split('\n').map((l) => l.match(/^\s*\d+\.\s+(.+)/)).filter(Boolean).map((m) => ({ text: m[1], status: 'todo' })) };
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
      send({ type: { preview: 'preview', undo: 'undoAll', open: 'openFolder', reveal: 'reveal' }[sb.dataset.sum], runId, root: box.dataset.root });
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
    ctx.attachments.forEach((a, i) => {
      const c = h('span', 'chip on', `${esc(a)}<button class="x" title="Remove">×</button>`);
      $('.x', c).onclick = () => send({ type: 'removeAttachment', index: i });
      chips.appendChild(c);
    });
    const add = h('button', 'chip add', '+ file');
    add.title = 'Attach files from the workspace';
    add.onclick = () => send({ type: 'attach' });
    chips.appendChild(add);
    $('#emptyTitle').textContent = ctx.editor && ctx.includeEditor ? `Ask about ${ctx.editor}` : 'Ask about your code';
  }

  // ---------- composer ----------
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 220) + 'px'; }
  function submit() {
    if (busy) { send({ type: 'stop' }); return; }
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    autosize();
    sendBtn.classList.remove('launch'); void sendBtn.offsetWidth; sendBtn.classList.add('launch');
    setTimeout(() => sendBtn.classList.remove('launch'), 420);
    send({ type: 'send', text });
  }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
  sendBtn.onclick = submit;
  $('#model').onclick = () => send({ type: 'configure' });

  // ---------- host messages ----------
  window.addEventListener('message', ({ data: m }) => {
    switch (m.type) {
      case 'model': {
        modelName = m.model || '';
        const btn = $('#model');
        btn.classList.toggle('off', !m.model);
        $('.name', btn).textContent = m.model || 'connect a model';
        $('.host', btn).textContent = m.model ? m.host : '';
        const st = $('#sentto');
        st.innerHTML = m.model ? `sent only to ${esc(m.host)} · <a data-log>log</a>` : '';
        const a = $('a', st); if (a) a.onclick = () => send({ type: 'openLog' });
        break;
      }
      case 'context': ctx = m; renderChips(); break;
      case 'history':
        messagesEl.innerHTML = '';
        m.items.forEach((it, i) => {
          if (it.role === 'user') return addUser(it.text, it.contextLabels, it.kind, it.errors);
          if (it.kind === 'plan') { planEl = planCard(false); renderPlan(planEl, planFromText(it.text)); $('.pt', planEl).textContent = 'plan'; return; }
          const a = addAssistant(it.text);
          if (it.interrupted && i === m.items.length - 1) addResume(a.el, '');
        });
        if (m.items.length && m.items[m.items.length - 1].role === 'user') {
          messagesEl.appendChild(h('div', 'resume', '<span>this message has no answer yet (the request was interrupted)</span><span class="ra"><button class="primary" data-resume="retry">Try again</button></span>'));
        }
        setEmpty();
        break;
      case 'user': addUser(m.text, m.contextLabels, m.kind, m.errors); break;
      case 'start': {
        current = addAssistant('', false, m.runId);
        setBusy(true);
        const cur = current;
        cur.t0 = Date.now();
        const tick = () => {
          if (current !== cur) return;
          const s = Math.round((Date.now() - cur.t0) / 1000);
          const text = cur.raw.replace(/^\s*<think>[\s\S]*?(<\/think>|$)/, '');
          const meta = $('.meta', cur.el);
          if (!cur.raw) meta.textContent = `waiting for ${modelName || 'the model'}… ${s}s${s > 30 ? ' (slow server: still working)' : ''}`;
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
      case 'delta': if (current) { if (!current.tFirst && !/^\s*<think>/.test(current.raw + m.text)) current.tFirst = Date.now(); current.raw += m.text; scheduleRender(); } break;
      case 'done':
        if (current) clearInterval(current.timer);
        if (current) {
          $('.content', current.el).innerHTML = current.raw ? render(current.raw, current.runId) : '<div class="prose muted">(no answer)</div>';
          current.el.classList.remove('live');
          if (m.interrupted) addResume(current.el, m.reason);
          $('.meta', current.el).innerHTML = `${(m.ms / 1000).toFixed(1)}s${m.stopped ? ' · stopped' : ''}${m.requestId ? ` · <a data-log>request #${m.requestId}</a>` : ''}`;
        }
        current = null; setBusy(false); toBottom();
        break;
      case 'project': {
        const a = current || answers.get(m.runId);
        if (a) $('.content', a.el).before(h('div', 'proj', `new project · <span>${esc(shortPath(m.root))}</span>`));
        break;
      }
      case 'fileStart':
        if (m.block != null) { const bp = blockPaths.get(m.runId) || {}; bp[m.block] = m.path; blockPaths.set(m.runId, bp); }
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
      case 'fileDone': fstate.set(`${m.runId}|${m.path}`, { status: 'done', added: m.added, removed: m.removed, isNew: m.isNew }); rerender(m.runId); break;
      case 'fileState': {
        const k = `${m.runId}|${m.path}`;
        fstate.set(k, { ...(fstate.get(k) || {}), status: m.status });
        rerender(m.runId);
        break;
      }
      case 'devStatus': {
        const a = answers.get(m.runId);
        if (!a) break;
        const k = m.key || 'dev';
        let line = $(`.devline[data-k="${k}"]`, a.el);
        if (!line) { line = h('div', 'devline'); line.dataset.k = k; $('.meta', a.el).before(line); }
        line.className = `devline${m.ok ? ' ok' : ''}${m.error ? ' err' : ''}`;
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
          <div class="sumrow"><span>${m.files.length} file${m.files.length === 1 ? '' : 's'} changed <span class="add">+${add}</span><span class="del">−${del}</span></span>
          <span class="sacts">${m.files.some((f) => /\.html?$/i.test(f.path)) ? '<button data-sum="preview">preview</button>' : ''}<button data-sum="undo">undo all</button>${m.inWorkspace ? '' : '<button data-sum="reveal" title="Show the folder in Explorer">folder</button>'}</span></div>`;
        $('.meta', a.el).before(box);
        toBottom(true);
        break;
      }
      case 'error': {
        if (current) clearInterval(current.timer);
        if (current && !current.raw) { current.el.remove(); current = null; }
        const el = h('div', 'msg error', `<div class="who">error</div><div class="text">${inline(m.message)}</div>${m.configure ? '<button class="link" data-configure>Connect a model →</button>' : ''}${m.setKey ? '<button class="link" data-setkey>Set API key →</button>' : ''}${m.retry ? '<button class="link" data-retry>Try again →</button>' : ''}`);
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
      case 'notice': messagesEl.appendChild(h('div', 'msg notice', `<div class="text">${inline(m.text)}</div>`)); toBottom(true); break;
      case 'cleared': messagesEl.innerHTML = ''; current = null; setBusy(false); setEmpty(); break;
      case 'focus': input.focus(); break;
      case 'planStart': planEl = planCard(true); setBusy(true); break;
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
