// GitHub panel (runs inside the webview).
(function () {
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: (m) => window.__mockHost && window.__mockHost(m) };
  const send = (m) => vscode.postMessage(m);
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MARK = '<svg class="gh" viewBox="0 0 24 24"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>';
  const ico = (d) => `<svg class="i" viewBox="0 0 16 16">${d}</svg>`;
  const I = {
    lock: ico('<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/>'),
    globe: ico('<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.6 1.6 2.3 3.4 2.3 5.5S9.6 11.9 8 13.5C6.4 11.9 5.7 10.1 5.7 8S6.4 4.1 8 2.5z"/>'),
    refresh: ico('<path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 2.8v2.8h-2.8"/>'),
    folder: ico('<path d="M2.5 4.5h3.8l1.3 1.5h5.9v6.5h-11z"/>'),
    pen: ico('<path d="M10.3 3.2l2.5 2.5-6.9 6.9H3.4v-2.5z"/><path d="M9 4.5l2.5 2.5"/>'),
    check: ico('<path d="M3.5 8.5l3 3 6-7"/>'),
    ext: ico('<path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5"/><path d="M11 9.5v3H3.5V5h3"/>'),
  };
  const app = $('#app');
  let st = null;
  let busy = '';
  let flash = null; // { kind: 'ok' | 'bad', text, url }
  let message = '';
  let isPrivate = true;

  const ago = (iso) => {
    const s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  };

  function render() {
    if (!st) { app.innerHTML = '<div class="pad muted"><span class="spin"></span>Loading…</div>'; return; }
    const note = flash ? `<div class="flash ${flash.kind}">${esc(flash.text)}${flash.url ? ` · <a data-open="${esc(flash.url)}">view</a>` : ''}</div>` : '';
    if (!st.signedIn) {
      app.innerHTML = `<div class="hero">${MARK}<h2>Put your projects on GitHub</h2>
        <p>Back up your work, share it with others and keep every version. No Git knowledge needed: Glazecode does the uploading.</p>
        ${st.note ? `<p class="warn">${esc(st.note)}</p>` : ''}${note}
        <button class="btn primary wide" data-act="signIn">${MARK}Connect GitHub</button>
        <button class="link" data-act="useToken">Use a token instead</button></div>`;
      return;
    }
    const u = st.user || {};
    const head = `<div class="me">${u.avatar ? `<img src="${esc(u.avatar)}&s=48" alt="">` : MARK}<div><b>${esc(u.name || '')}</b><small>@${esc(u.login || '')}</small></div><button class="icon" data-act="refresh" title="Refresh">${I.refresh}</button></div>`;
    if (st.offline) { app.innerHTML = head + `<div class="pad"><div class="flash bad">${esc(st.error)}</div><button class="btn" data-act="refresh">Try again</button></div>`; return; }
    if (!st.project) {
      app.innerHTML = head + `<div class="pad muted center">Open a folder, or ask the chat to build something. Its project shows up here, ready to publish.</div>${foot()}`;
      return;
    }
    if (!st.link || st.missing) {
      app.innerHTML = head + `<div class="pad">
        <div class="proj"><span class="folder">${I.folder}</span><b>${esc(st.project.name)}</b></div>
        ${st.missing ? `<div class="flash bad">The repository ${esc(st.link.owner)}/${esc(st.link.repo)} is gone or you lost access. Publish it again, or link another one.</div>` : ''}
        <label>Name on GitHub</label><input id="name" spellcheck="false" maxlength="90" value="${esc(st.suggestedName || '')}">
        <label>Description <i>optional</i></label><input id="desc" maxlength="300" placeholder="What is it?">
        <div class="seg"><button data-vis="private" class="${isPrivate ? 'on' : ''}">${I.lock}Private</button><button data-vis="public" class="${isPrivate ? '' : 'on'}">${I.globe}Public</button></div>
        <p class="hint">${isPrivate ? 'Only you (and people you invite) can see it.' : 'Anyone on the internet can see the code.'} Secret files such as .env are never uploaded.</p>
        ${note}
        <button class="btn primary wide" data-act="publish" ${busy ? 'disabled' : ''}>${busy ? `<span class="spin"></span>${esc(busy)}` : 'Publish to GitHub'}</button>
        <button class="link" data-act="linkExisting">Already on GitHub? Link an existing repository</button>
        ${st.project.hasGit ? '<p class="hint">This folder also has its own Git history. Glazecode uploads through GitHub\'s website API and doesn\'t touch it.</p>' : ''}
      </div>${foot()}`;
      return;
    }
    const ch = st.changes || [];
    const kinds = { A: 'added', M: 'changed', D: 'deleted' };
    app.innerHTML = head + `<div class="pad">
      <div class="repo"><a data-open="${esc(st.repo.url)}">${esc(st.repo.name)}</a><span class="badge">${st.repo.private ? 'private' : 'public'}</span></div>
      ${note}
      ${ch.length ? `
        <div class="sect">${ch.length} change${ch.length === 1 ? '' : 's'} to push</div>
        <ul class="changes">${ch.slice(0, 200).map((c) => `<li class="${c.kind}" title="${esc(kinds[c.kind])}" ${c.kind !== 'D' ? `data-file="${esc(c.path)}"` : ''}><i>${c.kind}</i><span>${esc(c.path)}</span></li>`).join('')}${ch.length > 200 ? `<li class="more">and ${ch.length - 200} more</li>` : ''}</ul>
        <div class="msg"><input id="msg" maxlength="200" placeholder="What did you change?" value="${esc(message)}"><button class="icon" data-act="suggest" title="Write the message for me">${I.pen}</button></div>
        <button class="btn primary wide" data-act="push" ${busy ? 'disabled' : ''}>${busy ? `<span class="spin"></span>${esc(busy)}` : `Push ${ch.length} change${ch.length === 1 ? '' : 's'} to GitHub`}</button>`
      : `<div class="synced">${I.check}Everything is on GitHub</div>`}
      ${(st.skipped || []).filter((x) => x.why === 'secret').length ? `<p class="hint">Not uploaded, because they can hold passwords: ${st.skipped.filter((x) => x.why === 'secret').map((x) => esc(x.rel)).join(', ')}</p>` : ''}
      ${(st.skipped || []).filter((x) => x.why !== 'secret').length ? `<p class="hint">Left out (too big or too many): ${st.skipped.filter((x) => x.why !== 'secret').slice(0, 5).map((x) => esc(x.rel)).join(', ')}</p>` : ''}
      ${st.history && st.history.length ? `<div class="sect">Recent pushes</div><ul class="hist">${st.history.map((h) => `<li data-open="${esc(h.url)}"><span>${esc(h.message)}</span><small>${ago(h.when)}</small></li>`).join('')}</ul>` : ''}
      <div class="row2"><button class="btn small" data-open="${esc(st.repo.url)}">Open on GitHub${I.ext}</button><button class="link small" data-act="unlink">Unlink</button></div>
    </div>${foot()}`;
  }

  const foot = () => '<div class="foot"><button class="link small" data-act="signOut">Sign out of GitHub here</button></div>';

  app.addEventListener('click', (e) => {
    const t = e.target;
    const a = t.closest('[data-act]');
    if (a) {
      const act = a.dataset.act;
      if (act === 'publish') { busy = 'Starting…'; flash = null; send({ type: 'publish', name: $('#name').value, description: $('#desc').value, isPrivate }); render(); return; }
      if (act === 'push') { message = $('#msg').value; busy = 'Starting…'; flash = null; send({ type: 'push', message }); render(); return; }
      if (act === 'suggest') { a.classList.add('think'); send({ type: 'suggest' }); return; }
      flash = null;
      send({ type: act });
      return;
    }
    const v = t.closest('[data-vis]');
    if (v) { const keep = [$('#name').value, $('#desc').value]; isPrivate = v.dataset.vis === 'private'; render(); $('#name').value = keep[0]; $('#desc').value = keep[1]; return; }
    const o = t.closest('[data-open]');
    if (o) { send({ type: 'open', url: o.dataset.open }); return; }
    const f = t.closest('[data-file]');
    if (f) send({ type: 'openFile', path: f.dataset.file });
  });
  app.addEventListener('input', (e) => { if (e.target.id === 'msg') message = e.target.value; });
  app.addEventListener('keydown', (e) => { if (e.target.id === 'msg' && e.key === 'Enter') { const b = $('[data-act="push"]'); if (b && !b.disabled) b.click(); } });

  window.addEventListener('message', ({ data: m }) => {
    if (m.type === 'state') { st = m; busy = ''; render(); }
    if (m.type === 'busy') { busy = m.text; render(); }
    if (m.type === 'done') { busy = ''; message = ''; flash = { kind: 'ok', text: m.text, url: m.url }; render(); }
    if (m.type === 'error') { busy = ''; flash = { kind: 'bad', text: m.text }; render(); }
    if (m.type === 'message') { message = m.text; const i = $('#msg'); if (i) { i.value = m.text; i.focus(); } const s = $('[data-act="suggest"]'); if (s) s.classList.remove('think'); }
  });
  render();
  send({ type: 'ready' });
})();
