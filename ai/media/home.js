(function () {
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: (m) => window.__mockHost && window.__mockHost(m) };
  const send = (m) => vscode.postMessage(m);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const app = document.getElementById('app');

  const keys = (k) => k ? `<span class="keys">${k.split(' ').map((chord) => chord.split('+').map((x) => `<kbd>${esc(x)}</kbd>`).join('')).join('<span class="then"></span>')}</span>` : '';
  const MARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1" y="1" width="22" height="22" rx="5" class="tile"/><rect x="9.8" y="8.9" width="4.4" height="8.1" class="glass"/><g class="ink"><rect x="5" y="5" width="9.2" height="11.1"/><rect x="9.8" y="7.9" width="9.2" height="11.1"/></g></svg>';

  const START = [
    ['Open folder…', 'workbench.action.files.openFolder', 'Ctrl+K Ctrl+O'],
    ['New file', 'workbench.action.files.newUntitledFile', 'Ctrl+N'],
    ['Clone repository…', 'git.clone', ''],
    ['Chat with your model', 'glazecode.openChat', 'Ctrl+L'],
  ];
  const KEYS = [
    ['Edit with AI', 'Ctrl+I'],
    ['Accept edit', 'Ctrl+Enter'],
    ['Reject edit', 'Ctrl+Backspace'],
    ['Go to file', 'Ctrl+P'],
    ['Commands', 'Ctrl+Shift+P'],
  ];

  function modelBlock(s) {
    if (!s.model) {
      return `<div class="model empty">
        <p>No model connected. Glazecode works with Ollama, LM Studio, llama.cpp, vLLM, or any OpenAI- or Anthropic-compatible server you run.</p>
        <button class="link strong" data-cmd="glazecode.setupAI">Set up AI →</button>
      </div>`;
    }
    const st = s.online === null ? ['wait', 'checking'] : s.online ? ['ok', 'online'] : ['bad', 'unreachable'];
    return `<div class="model">
      <div class="state ${st[0]}"><span class="dot"></span>${st[1]}</div>
      <dl>
        <dt>chat</dt><dd>${esc(s.model)}</dd>
        <dt>complete</dt><dd>${s.autocomplete ? esc(s.autocomplete) : '<span class="muted">off</span>'}</dd>
        <dt>endpoint</dt><dd>${esc(s.host)}</dd>
        <dt>traffic</dt><dd>${s.requests} request${s.requests === 1 ? '' : 's'} this session</dd>
      </dl>
      <div class="links">
        <button class="link" data-cmd="glazecode.configureModel">Switch model</button>
        <button class="link" data-cmd="glazecode.openLog">Open traffic log</button>
        <button class="link" data-cmd="glazecode.openSettings">Settings</button>
      </div>
    </div>`;
  }

  function render(s) {
    app.innerHTML = `
      <div class="wrap">
        <header>
          <div class="brand">${MARK}<span>Glazecode</span></div>
          <div class="ver">${esc(s.version)} <span class="muted">· VSCodium ${esc(s.base)}</span></div>
        </header>

        ${s.update ? `<div class="update">
          <span><b>Glazecode ${esc(s.update.version)}</b> is available.</span>
          <button class="btn" data-cmd="glazecode.installUpdate">Update and restart</button>
          <button class="link" data-cmd="glazecode.openReleaseNotes">What's new</button>
        </div>` : ''}

        <div class="cols">
          <section>
            <h2>Start</h2>
            <ul class="rows">${START.map(([l, c, k]) => `<li><button data-cmd="${c}"><span>${l}</span>${keys(k)}</button></li>`).join('')}</ul>
          </section>
          <section>
            <h2>Recent</h2>
            ${s.recent.length
              ? `<ul class="rows">${s.recent.map((r) => `<li><button data-recent="${esc(r.uri)}" title="${esc(r.path)}"><span>${esc(r.label)}</span><span class="path">${esc(r.path)}</span></button></li>`).join('')}</ul>`
              : '<p class="muted pad">Folders you open will show up here.</p>'}
          </section>
        </div>

        <section>
          <h2>Model</h2>
          ${modelBlock(s)}
        </section>

        <section>
          <h2>Keys</h2>
          <ul class="keyrow">${KEYS.map(([l, k]) => `<li>${l}${keys(k)}</li>`).join('')}</ul>
        </section>

        <footer>
          <span>Talks only to endpoints you configure. No account, no telemetry. <button class="link" data-cmd="glazecode.openLog">Verify</button></span>
          <label><input type="checkbox" id="startup" ${s.showOnStartup ? 'checked' : ''}> Show on startup</label>
        </footer>
      </div>`;

    app.querySelectorAll('[data-cmd]').forEach((b) => (b.onclick = () => send({ type: 'command', command: b.dataset.cmd })));
    app.querySelectorAll('[data-recent]').forEach((b) => (b.onclick = () => send({ type: 'openRecent', uri: b.dataset.recent })));
    document.getElementById('startup').onchange = (e) => send({ type: 'toggleStartup', value: e.target.checked });
  }

  window.addEventListener('message', ({ data }) => data.type === 'state' && render(data));
  send({ type: 'ready' });
})();
