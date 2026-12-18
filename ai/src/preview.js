// Live preview inside Glazecode. A tiny web server bound to 127.0.0.1 (never reachable from
// other machines) serves the project folder (or proxies the project's own dev server, e.g. Vite),
// adds live reload, and reports runtime errors from the page back to Glazecode so the AI can fix them.
const vscode = require('vscode');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safeJoin } = require('./files');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.jsx': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8', '.tsx': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.map': 'application/json', '.mp4': 'video/mp4',
};

// Injected at the top of every previewed page: reports errors, signals "loaded", live-reloads (static mode).
const REPORTER = `<script>(()=>{const E="/__glazecode/error";const s=(m)=>{try{fetch(E,{method:"POST",body:String(m).slice(0,3000),keepalive:true})}catch(e){}};
addEventListener("error",(e)=>{const t=e.target;if(t&&t!==window){const u=t.src||t.href;if(u&&u.startsWith(location.origin)&&/^(SCRIPT|LINK)$/.test(t.tagName))s("Failed to load "+u.slice(location.origin.length));return;}
s(e.error&&e.error.stack?e.error.stack:(e.message+(e.filename?" at "+e.filename.replace(location.origin,"")+":"+e.lineno:"")));},true);
addEventListener("unhandledrejection",(e)=>s("Unhandled promise rejection: "+(e.reason&&e.reason.stack||e.reason)));
const ce=console.error;console.error=function(...a){const m=a.map((x)=>x&&x.stack||(typeof x==="object"?JSON.stringify(x):String(x))).join(" ");if(!/^Warning:|Download the React DevTools/.test(m))s(m);return ce.apply(this,a);};
addEventListener("load",()=>setTimeout(()=>{fetch("/__glazecode/loaded",{method:"POST",body:document.body&&document.body.innerText.trim().length?"content":"empty"}).catch(()=>{});},1200));
})();</script>`;
const RELOAD = '<script>(()=>{try{const s=new EventSource("/__glazecode/reload");s.onmessage=()=>location.reload();}catch(e){}})();</script>';

let server;
let port;
let root; // folder being served
let page = 'index.html'; // page shown in the panel, relative to root
let devUrl = null; // when set, requests are proxied to the project's dev server (e.g. Vite)
let panel;
let reloadTimer;
const clients = new Set();
let errors = []; // runtime errors reported by the page since clearErrors()
let loadWaiters = [];
let lastLoad = null; // 'content' | 'empty'

function inject(html, live) {
  const add = REPORTER + (live ? RELOAD : '');
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + add);
  return add + html;
}

function readBody(req) {
  return new Promise((resolve) => { let b = ''; req.on('data', (c) => { if (b.length < 10000) b += c; }); req.on('end', () => resolve(b)); });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/__glazecode/reload') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/__glazecode/error') {
    const msg = (await readBody(req)).trim();
    if (msg && !errors.includes(msg) && errors.length < 30) errors.push(msg);
    res.writeHead(204); res.end(); return;
  }
  if (url.pathname === '/__glazecode/loaded') {
    lastLoad = (await readBody(req)).trim() || 'content';
    const w = loadWaiters; loadWaiters = []; w.forEach((f) => f(lastLoad));
    res.writeHead(204); res.end(); return;
  }
  if (devUrl) return proxy(req, res);
  if (!root) { res.writeHead(404); res.end(); return; }
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
  let full;
  try { full = safeJoin(root, rel); } catch { res.writeHead(403); res.end('Forbidden'); return; }
  if (fs.existsSync(full) && fs.statSync(full).isDirectory()) full = path.join(full, 'index.html');
  if (!fs.existsSync(full)) {
    const index = path.join(root, 'index.html'); // single-page apps: unknown routes get index.html
    if (!path.extname(rel) && fs.existsSync(index)) full = index;
    else { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end(`Not found: ${rel}`); return; }
  }
  const ext = path.extname(full).toLowerCase();
  const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' };
  if (ext === '.html' || ext === '.htm') {
    res.writeHead(200, headers);
    // the hidden browser that takes pictures (eyes.js) waits until nothing loads anymore, so it gets no live reload
    res.end(inject(fs.readFileSync(full, 'utf8'), !url.searchParams.has('glazecode-look')));
    return;
  }
  res.writeHead(200, headers);
  fs.createReadStream(full).pipe(res);
}

/** Forward a request to the dev server, adding the error reporter to HTML pages. */
function proxy(req, res) {
  const t = new URL(devUrl);
  const headers = { ...req.headers, host: t.host, 'accept-encoding': 'identity' };
  delete headers.origin;
  delete headers.referer;
  const pr = http.request({ hostname: t.hostname, port: t.port, path: req.url, method: req.method, headers }, (r) => {
    const type = r.headers['content-type'] || '';
    if (!type.includes('text/html')) { res.writeHead(r.statusCode, r.headers); r.pipe(res); return; }
    let body = '';
    r.setEncoding('utf8');
    r.on('data', (c) => (body += c));
    r.on('end', () => {
      const h = { ...r.headers };
      delete h['content-length'];
      res.writeHead(r.statusCode, h);
      res.end(inject(body, false));
    });
  });
  pr.on('error', (e) => { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end(`Dev server not reachable: ${e.message}`); });
  req.pipe(pr);
}

/** WebSocket (Vite hot reload) pass-through. */
function upgrade(req, socket, head) {
  if (!devUrl) { socket.destroy(); return; }
  const t = new URL(devUrl);
  const up = net.connect(Number(t.port), t.hostname, () => {
    const h = { ...req.headers, host: t.host };
    delete h.origin;
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    if (head && head.length) up.write(head);
    socket.pipe(up).pipe(socket);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
}

function start() {
  if (server) return Promise.resolve(port);
  return new Promise((resolve, reject) => {
    server = http.createServer((q, s) => { handle(q, s).catch(() => { try { s.writeHead(500); s.end(); } catch { /* closed */ } }); });
    server.on('upgrade', upgrade);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(port); });
  });
}

/** Ask open preview pages to reload (debounced). */
function refresh() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => { for (const c of clients) c.write('data: reload\n\n'); }, 150);
}

const shownUrl = () => `http://127.0.0.1:${port}/${devUrl ? '' : page.split('/').map(encodeURIComponent).join('/')}`;

/**
 * The address of a project's page for a look without the panel (eyes.js), or ''. While the panel shows another project
 * nothing is touched.
 */
async function address(projectRoot) {
  const look = () => (devUrl ? shownUrl() : `${shownUrl()}?glazecode-look`);
  if (root === projectRoot && port && (panel || devUrl)) return look();
  if (panel || !fs.existsSync(path.join(projectRoot, 'index.html'))) return '';
  devUrl = null;
  root = projectRoot;
  page = 'index.html';
  await start();
  return look();
}

async function panelHtml() {
  const ext = await vscode.env.asExternalUri(vscode.Uri.parse(shownUrl()));
  const src = ext.toString(true);
  const origin = `${ext.scheme}://${ext.authority}`;
  const nonce = crypto.randomBytes(16).toString('base64');
  const safe = src.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const label = devUrl ? `${devUrl} (dev server)` : src;
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin} http://127.0.0.1:${port}; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  html,body{margin:0;height:100%;background:#1c1b19;overflow:hidden}
  .bar{display:flex;align-items:center;gap:8px;height:30px;padding:0 10px;background:#141312;border-bottom:1px solid #2e2b28;font:11.5px ui-monospace,Consolas,monospace;color:#8f897f}
  .bar .url{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .bar .dot{width:6px;height:6px;border-radius:50%;background:#a9c47f}
  .bar button{background:none;border:1px solid #2e2b28;color:#d9d4ca;border-radius:4px;font:inherit;padding:2px 8px;cursor:pointer}
  .bar button:hover{border-color:#a585f2}
  iframe{border:0;width:100%;height:calc(100% - 31px);background:#fff;display:block}
</style></head><body>
<div class="bar"><span class="dot" title="Live"></span><span class="url">${label.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span><button id="r">reload</button><button id="o">browser ↗</button></div>
<iframe id="f" src="${safe}" allow="clipboard-read; clipboard-write"></iframe>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const f = document.getElementById('f');
  document.getElementById('r').onclick = () => { f.src = f.src; };
  document.getElementById('o').onclick = () => vscode.postMessage({ type: 'external' });
</script></body></html><!-- ${Date.now()} -->`;
}

async function openPanel(context) {
  if (!panel) {
    panel = vscode.window.createWebviewPanel('glazecode.preview', 'Preview', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
      enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [],
    });
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'tab-icon.svg');
    panel.onDidDispose(() => { panel = undefined; });
    panel.webview.onDidReceiveMessage((m) => { if (m.type === 'external') vscode.env.openExternal(vscode.Uri.parse(devUrl || shownUrl())); });
  } else {
    panel.reveal(undefined, true);
  }
}

/**
 * Show the preview. `uri` is the page to show; `projectRoot` (optional) is the folder to serve,
 * which defaults to the page's own folder.
 */
async function show(uri, context, projectRoot) {
  if (!uri) {
    const ed = vscode.window.activeTextEditor;
    if (ed && /\.html?$/i.test(ed.document.fileName)) uri = ed.document.uri;
  }
  if (!uri) { vscode.window.showWarningMessage('Open an HTML file to preview it.'); return; }
  devUrl = null;
  root = projectRoot || path.dirname(uri.fsPath);
  page = path.relative(root, uri.fsPath).replace(/\\/g, '/');
  if (page.startsWith('..')) { root = path.dirname(uri.fsPath); page = path.basename(uri.fsPath); }
  await start();
  await openPanel(context);
  panel.title = `Preview · ${path.basename(page)}`;
  panel.webview.html = await panelHtml();
}

/** Show a running dev server (Vite etc.) for a project folder, through the local proxy. */
async function showUrl(url, context, projectRoot) {
  devUrl = url;
  root = projectRoot;
  await start();
  await openPanel(context);
  panel.title = `Preview · ${path.basename(projectRoot)}`;
  panel.webview.html = await panelHtml();
}

/** Reload the page from scratch (used before checking for errors). */
async function reload() {
  if (!panel) return false;
  panel.webview.html = await panelHtml();
  return true;
}

function clearErrors() { errors = []; lastLoad = null; }
function takeErrors() { const e = errors; errors = []; return e; }
/** Resolves with 'content' / 'empty' when the page reports it finished loading, or null on timeout. */
function waitLoaded(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => { loadWaiters = loadWaiters.filter((f) => f !== done); resolve(null); }, ms);
    const done = (v) => { clearTimeout(t); resolve(v); };
    loadWaiters.push(done);
  });
}

function register(context) {
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => { if (root && !devUrl && doc.uri.fsPath.startsWith(root)) refresh(); }),
    vscode.commands.registerCommand('glazecode.preview', (uri) => show(uri instanceof vscode.Uri ? uri : undefined, context)),
    vscode.commands.registerCommand('glazecode.refreshPreview', () => (devUrl ? reload() : refresh())),
    vscode.commands.registerCommand('glazecode.openPreviewInBrowser', () => port && vscode.env.openExternal(vscode.Uri.parse(devUrl || shownUrl()))),
    { dispose: () => { for (const c of clients) c.end(); if (server) server.close(); } },
  );
}

module.exports = {
  address, lastLoad: () => lastLoad, register, show, showUrl, reload, refresh, clearErrors, takeErrors, waitLoaded,
  isDev: () => !!devUrl, isShowing: () => !!panel, servedRoot: () => root,
  _handle: handle, _upgrade: upgrade, _setRoot: (r) => { root = r; }, _setDev: (u) => { devUrl = u; }, _inject: inject,
};
