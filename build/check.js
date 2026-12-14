// Quick self-test, no editor needed:  node build/check.js
//  1. syntax-checks every JS file and parses every JSON file
//  2. verifies every command used in package.json is registered in extension.js
//  3. runs the provider code against a fake OpenAI- and Anthropic-style server
const fs = require('fs');
const path = require('path');
const http = require('http');
const Module = require('module');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const ai = path.join(root, 'ai');
let failed = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => { console.log(`  ✗ ${m}`); failed++; };

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

console.log('Syntax');
for (const f of [...walk(ai), ...walk(__dirname)]) {
  if (f.endsWith('.js')) { try { execFileSync(process.execPath, ['--check', f]); } catch { bad(`syntax: ${path.relative(root, f)}`); } }
  if (f.endsWith('.json')) { try { JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { bad(`json: ${path.relative(root, f)} ${e.message}`); } }
}
JSON.parse(fs.readFileSync(path.join(root, 'brand.json'), 'utf8'));
ok('all JS/JSON files parse');

console.log('Manifest');
const pkg = JSON.parse(fs.readFileSync(path.join(ai, 'package.json'), 'utf8'));
const src = fs.readdirSync(path.join(ai, 'src')).map((f) => fs.readFileSync(path.join(ai, 'src', f), 'utf8')).join('\n');
const declared = new Set(pkg.contributes.commands.map((c) => c.command));
const used = [
  ...pkg.contributes.keybindings.map((k) => k.command),
  ...Object.values(pkg.contributes.menus).flat().map((m) => m.command),
];
for (const c of declared) if (!src.includes(`'${c}'`)) bad(`command declared but not registered: ${c}`);
for (const c of used) if (!declared.has(c)) bad(`command used but not declared: ${c}`);
for (const t of pkg.contributes.themes) if (!fs.existsSync(path.join(ai, t.path))) bad(`theme file missing: ${t.path}`);
for (const w of pkg.contributes.walkthroughs.flatMap((w) => w.steps)) if (!fs.existsSync(path.join(ai, w.media.markdown))) bad(`walkthrough media missing: ${w.media.markdown}`);
ok('commands, themes and walkthrough files are consistent');

// ---- minimal vscode stub so providers.js / log.js run under plain node ----
const settings = { apiType: 'openai', baseUrl: '', chatModel: 'test-model', temperature: 0.2, maxTokens: 64, extraHeaders: {}, 'log.saveToDisk': false };
const secretStore = new Map();
const vscodeStub = {
  EventEmitter: class { constructor() { this.l = []; this.event = (f) => this.l.push(f); } fire(v) { this.l.forEach((f) => f(v)); } dispose() {} },
  window: { createOutputChannel: () => (vscodeStub.channel = { lines: [], appendLine(l) { this.lines.push(l); }, show() {}, dispose() {} }) },
  workspace: { getConfiguration: () => ({ get: (k, d) => (k in settings ? settings[k] : d) }) },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === 'vscode' ? vscodeStub : origLoad.call(this, req, ...rest); };
const log = require(path.join(ai, 'src', 'log.js'));
const providers = require(path.join(ai, 'src', 'providers.js'));
log.init({ globalStorageUri: { fsPath: path.join(require('os').tmpdir(), 'glazecode-check') }, subscriptions: [] });
providers.init({ secrets: { get: async (k) => secretStore.get(k), store: async (k, v) => secretStore.set(k, v), delete: async (k) => secretStore.delete(k) } });

// ---- fake model server ----
const seen = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push({ url: req.url, headers: req.headers, body: body && JSON.parse(body) });
    if (req.url.endsWith('/models')) { res.end(JSON.stringify({ data: [{ id: 'b-model' }, { id: 'a-model' }] })); return; }
    if (req.url === '/v1/completions') { res.end(JSON.stringify({ choices: [{ text: 'return a + b;' }] })); return; }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const t of ['Hel', 'lo ', 'world']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    if (req.url === '/anthropic/messages') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: message_start\ndata: {"type":"message_start"}\n\n');
      for (const t of ['Hi ', 'there']) res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } })}\n\n`);
      res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      return;
    }
    if (req.url === '/plan/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const t of String(global.planReply || '').match(/[\s\S]{1,12}/g) || []) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    if (req.url === '/cf/chat/completions') { res.writeHead(502, { 'Content-Type': 'text/html' }); res.end('<!DOCTYPE html><html><head><title>ai.example.test | 502: Bad gateway</title></head><body><div id="cf-wrapper">...</div></body></html>'); return; }
    res.writeHead(404); res.end('{"error":"nope"}');
  });
});

(async () => {
  console.log('Providers (against a fake local server)');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    settings.baseUrl = `http://127.0.0.1:${port}/v1`;
    await providers.storeApiKey(settings.baseUrl, 'sk-secret-123');
    let finish;
    const text = await providers.chat({ messages: [{ role: 'user', content: 'hi' }], purpose: 'test', system: 'sys', onFinish: (r) => { finish = r; } });
    text === 'Hello world' ? ok('OpenAI-style streaming chat') : bad(`OpenAI chat got "${text}"`);
    finish === 'length' ? ok('detects an answer cut off by the token limit') : bad(`finish reason: ${finish}`);
    const last = seen[seen.length - 1];
    last.headers.authorization === 'Bearer sk-secret-123' ? ok('API key sent as Bearer token') : bad('API key header missing');
    last.body.messages[0].role === 'system' ? ok('system prompt sent first') : bad('system prompt missing');

    {
      const keep = settings.baseUrl;
      settings.baseUrl = `http://127.0.0.1:${port}/cf`;
      try { await providers.chat({ messages: [{ role: 'user', content: 'hi' }] }); bad('502 not raised'); } catch (e) {
        e.retryable && /Cloudflare says: "ai.example.test \| 502: Bad gateway"/.test(e.message) && !e.message.includes('<html') ? ok('Cloudflare 502 page -> one readable line, marked for retry') : bad(`502 message: ${e.message}`);
      }
      settings.baseUrl = keep;
    }
    const fim = await providers.completeFim({ prompt: 'function add(a, b) {', suffix: '}', model: 'test-model' });
    fim === 'return a + b;' ? ok('fill-in-the-middle completion') : bad(`FIM got "${fim}"`);

    const models = await providers.listModels('openai', settings.baseUrl, '');
    models.join(',') === 'a-model,b-model' ? ok('model listing (sorted)') : bad(`models: ${models}`);

    settings.apiType = 'anthropic';
    settings.baseUrl = `http://127.0.0.1:${port}/anthropic`;
    await providers.storeApiKey(settings.baseUrl, 'ant-key');
    const a = await providers.chat({ messages: [{ role: 'user', content: 'hi' }], purpose: 'test', system: 'sys' });
    a === 'Hi there' ? ok('Anthropic-style streaming chat') : bad(`Anthropic chat got "${a}"`);
    const al = seen[seen.length - 1];
    al.headers['x-api-key'] === 'ant-key' && al.body.system === 'sys' ? ok('Anthropic key + system field') : bad('Anthropic headers/body wrong');

    settings.baseUrl = `http://127.0.0.1:${port}/missing`;
    try { await providers.chat({ messages: [{ role: 'user', content: 'x' }], purpose: 'test' }); bad('404 should throw'); }
    catch (e) { /HTTP 404/.test(e.message) ? ok('HTTP errors surface with status') : bad(`error: ${e.message}`); }

    settings.baseUrl = 'http://127.0.0.1:1/v1';
    settings.apiType = 'openai';
    try { await providers.chat({ messages: [{ role: 'user', content: 'x' }], purpose: 'test' }); bad('unreachable should throw'); }
    catch (e) { /Could not reach/.test(e.message) ? ok('friendly message when server is down') : bad(`error: ${e.message}`); }

    const logText = vscodeStub.channel.lines.join('\n');
    !logText.includes('sk-secret-123') && !logText.includes('ant-key') && logText.includes('***redacted***')
      ? ok('API keys are redacted in the traffic log') : bad('API key leaked into the log');
    log.count() >= 6 ? ok(`traffic log recorded ${log.count()} requests`) : bad('log count too low');

    const { newer } = require(path.join(ai, 'src', 'updater.js'));
    newer('0.2.0', '0.1.9') && newer('1.10.0', '1.9.3') && !newer('0.1.0', '0.1.0') && !newer('0.1.0', '0.2.0')
      ? ok('updater version comparison') : bad('updater version comparison');
    const F = require(path.join(ai, 'src', 'files.js'));
    const ans = 'Here you go:\n```html index.html\n<h1>Hi</h1>\n```\n```css:css/style.css\nh1{}\n```\n```js title="script.js"\nalert(1)\n```';
    const ex = F.extractFiles(ans).map((f) => f.path).join(',');
    ex === 'index.html,css/style.css,script.js' ? ok('files: paths from fence info') : bad(`files: got ${ex}`);
    const fb = F.extractFiles('```html\n<p>x</p>\n```\n```css\np{}\n```').map((f) => f.path).join(',');
    fb === 'index.html,style.css' ? ok('files: default names when model gives none') : bad(`files fallback: ${fb}`);
    F.extractFiles('```js ../../evil.js\nx\n```\n```js C:/Windows/x.js\ny\n```').length === 0 ? ok('files: refuses paths outside the project') : bad('files: unsafe path accepted');
    try { F.safeJoin('C:/proj', '../x'); bad('safeJoin escape'); } catch { ok('files: safeJoin blocks escapes'); }
    const A = require(path.join(ai, 'src', 'agent.js'));
    const d = A.lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n');
    JSON.stringify(d) === JSON.stringify({ added: [1, 3], removed: [{ line: 1, lines: ['b'] }] }) ? ok('agent: line diff (+/-)') : bad(`agent diff: ${JSON.stringify(d)}`);
    A.lineDiff('', 'x\ny').added.length === 2 ? ok('agent: new file is all added') : bad('agent: new file diff');
    const live = A.parseStreaming('Sure.\n```html index.html\n<h1>Hi</h1>\n<p>par');
    live.length === 1 && live[0].content === '<h1>Hi</h1>' && !live[0].closed ? ok('agent: streams a half-written file (no partial line)') : bad(`agent stream: ${JSON.stringify(live)}`);
    const fin = A.parseStreaming('```css style.css\na{}\n```\nDone.', true);
    fin[0].closed && fin[0].content === 'a{}' ? ok('agent: closed block detected') : bad('agent closed block');
    const ip = (before, info, content, closed = true, hints) => A.inferPath({ before, info, content, closed }, { hints });
    ip("I'll continue the App.jsx file by completing the dog facts array.", 'javascriptreact', 'const { useState } = React;\nconst App = () => {') === 'App.jsx' ? ok('agent: unlabeled block -> file named in the sentence (your screenshot case)') : bad('infer from prose');
    ip('Here:', 'jsx', '// src/components/Header.jsx\nexport default function Header() {}') === 'src/components/Header.jsx' ? ok('agent: unlabeled block -> path in first-line comment') : bad('infer from comment');
    ip('Run App.jsx with:', 'sh', 'npm run dev') === '' ? ok('agent: shell commands are never written to files') : bad('infer sh');
    ip('A fix:', 'js', 'x = 1;\ny = 2;', true, [{ rel: 'App.jsx', lines: 200 }]) === '' ? ok('agent: a small snippet does not overwrite the open file') : bad('infer snippet');
    ip('Updated version:', 'jsx', Array(150).fill('x;').join('\n'), true, [{ rel: 'App.jsx', lines: 200 }]) === 'App.jsx' ? ok('agent: a whole-file block goes to the open file') : bad('infer whole file');
    F.fileRules(true).includes('vite.config.js') && F.fileRules(false).includes('unpkg.com/react@18') ? ok('files: Vite rules with npm, CDN rules without') : bad('files: rules');
    F.slugFromPrompt('make me an website for my dental clinic in german react') === 'dental-clinic-german-react' ? ok('files: project folder name from request') : bad(`slug: ${F.slugFromPrompt('make me an website for my dental clinic in german react')}`);
    providers.cleanCode('```js\nconst a = 1;\n```') === 'const a = 1;' ? ok('cleanCode strips fences') : bad('cleanCode fences');
    providers.cleanCode('<think>hmm</think>x = 1') === 'x = 1' ? ok('cleanCode strips <think> blocks') : bad('cleanCode think');
    // ---- step-by-step mode
    {
      const expect = (c, m) => (c ? ok(m) : bad(m));
      const plan = require('../ai/src/plan');
      expect(plan.needsPlan('make a website about dogs with a breed list'), 'plan: new website request is planned');
      expect(plan.needsPlan('erstelle eine webseite über hunde'), 'plan: German request is planned');
      expect(!plan.needsPlan('what is react and how does it work?'), 'plan: questions are answered directly');
      expect(!plan.needsPlan('make the header blue please', { projectFiles: 6 }), 'plan: small change in an existing project is not planned');
      expect(!plan.needsPlan('make a website about dogs', { mode: 'off' }), 'plan: setting off disables it');
      expect(plan.needsPlan('fix the footer spacing on mobile', { mode: 'always' }), 'plan: setting always plans');
      const parsed = plan.parsePlan('<think>hmm 1. no</think>Here is the plan:\n1. **Set up** the Vite project\n2) Add the breed list\n- Add the facts section\nGood luck');
      expect(parsed.length === 3 && parsed[0] === 'Set up the Vite project' && parsed[2] === 'Add the facts section', 'plan: reads numbered/bulleted steps, ignores thinking and prose');
      const sp = plan.stepPrompt('dogs site', ['a', 'b', 'c'], 1);
      expect(/Do ONLY step 2 of 3 now: b/.test(sp) && /1\. a {2}\(done\)/.test(sp) && !/last step/.test(sp), 'plan: step instruction marks done/current steps');

      // Drive the real chat engine (answers faked; planning goes to the fake server).
      const disp = { dispose() {} };
      const anyFn = () => new Proxy(function () { return disp; }, { get: (f, fk) => (fk === 'prototype' ? {} : anyFn()) });
      const wrap = (o) => new Proxy(o, { get: (t2, k) => (k in t2 ? (t2[k] && typeof t2[k] === 'object' && !Array.isArray(t2[k]) ? wrap(t2[k]) : t2[k]) : anyFn()) });
      const loose = wrap(vscodeStub);
      Module._load = function (req, ...rest) { return req === 'vscode' ? loose : origLoad.call(this, req, ...rest); };
      const { ChatViewProvider } = require('../ai/src/chat');
      Module._load = function (req, ...rest) { return req === 'vscode' ? vscodeStub : origLoad.call(this, req, ...rest); };
      const keepUrl = settings.baseUrl;
      settings.baseUrl = `http://127.0.0.1:${port}/plan`;
      const mem = new Map();
      const context = { globalState: { get: (k) => mem.get(k), update: async (k, v) => { mem.set(k, v); } }, subscriptions: [], extensionUri: {} };
      const make = (outcomes) => {
        const chat = new ChatViewProvider(context);
        chat.posts = []; chat.calls = [];
        chat.post = (m) => chat.posts.push(m);
        chat.root = () => null;
        chat.canRun = () => false;
        chat.pushContext = () => {};
        chat.includeEditor = false;
        chat.answer = async function () {
          const last = this.messages[this.messages.length - 1];
          this.calls.push(last.display || last.content);
          const out = outcomes.shift() || 'ok';
          this.messages.push({ role: 'assistant', content: 'files…', interrupted: out !== 'ok' });
          this.lastOutcome = out;
        };
        return chat;
      };
      global.planReply = '1. Set up the skeleton\n2. Add the breed list\n3. Add the facts section';
      let chat = make([]);
      await chat.send('make a website about dogs with a breed list');
      expect(chat.calls.join(' | ') === 'Step 1/3 · Set up the skeleton | Step 2/3 · Add the breed list | Step 3/3 · Add the facts section', 'plan: runs every step in order');
      expect(chat.plan.state === 'done' && chat.plan.steps.every((x) => x.status === 'done'), 'plan: finished plan is marked done');
      expect(chat.messages.map((m) => m.role[0]).join('') === 'uauauaua', 'plan: user/assistant turns alternate');
      expect(chat.posts.some((m) => m.type === 'planDelta') && chat.posts.filter((m) => m.type === 'plan').length >= 4, 'plan: plan streams in and updates live');
      expect(chat.lastUserText() === 'make a website about dogs with a breed list', 'plan: project folder is still named after the request');

      chat = make(['ok', 'stopped']);
      await chat.send('make a website about cats with a gallery');
      expect(chat.plan.state === 'paused' && chat.plan.index === 1 && chat.plan.steps[1].status === 'paused' && chat.calls.length === 2, 'plan: a stopped step pauses the plan');
      const saved = mem.get('glazecode.chat');
      expect(saved.plan && saved.plan.state === 'paused', 'plan: paused plan is saved');
      await chat.continuePlan();
      expect(chat.calls.slice(2).join(' | ') === 'continue | Step 3/3 · Add the facts section' && chat.plan.state === 'done', 'plan: Continue plan finishes the step, then goes on');

      mem.set('glazecode.chat', { id: 'z', messages: [{ role: 'user', content: 'x' }], plan: { goal: 'x', steps: [{ text: 'a', status: 'done' }, { text: 'b', status: 'active' }], index: 1, state: 'running' } });
      chat = make([]);
      expect(chat.plan.state === 'paused' && chat.plan.steps[1].status === 'paused', 'plan: a plan cut off by a closed window comes back paused');

      global.planReply = '1. Just do it';
      chat = make([]);
      await chat.send('make a tiny website that says hello');
      expect(chat.plan === null && chat.calls.length === 1 && chat.posts.some((m) => m.type === 'planCancel'), 'plan: a one-step plan is built in one go');

      chat = make([]);
      await chat.send('what does useState do in react?');
      expect(chat.calls.length === 1 && !chat.posts.some((m) => m.type === 'planStart'), 'plan: no planning for a question');
      settings.baseUrl = keepUrl;
    }
  } catch (e) {
    bad(`unexpected: ${e.stack}`);
  } finally {
    server.close();
  }
  // ---------- dev server runner (fake "npm run dev" that prints a Vite-style URL) ----------
  {
    const os = require('os');
    vscodeStub.window.createTerminal = (o) => { o.pty.open(); return { show() {}, dispose() {} }; };
    vscodeStub.ThemeIcon = class {};
    const D = require(path.join(ai, 'src', 'devserver.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-dev-'));
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'fake-vite.js'), "console.log('\\x1b[32m  VITE v5.4.0  ready\\x1b[0m\\n  ➜  Local:   \\x1b[36mhttp://localhost:5199/\\x1b[0m'); setInterval(() => {}, 1000);");
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { dev: 'node fake-vite.js' } }));
    D.hasDevScript(dir) ? ok('devserver: detects npm project with dev script') : bad('devserver: dev script');
    try {
      const url = await D.ensure(dir);
      url === 'http://localhost:5199/' ? ok('devserver: starts dev server and reads its URL') : bad(`devserver url: ${url}`);
      (await D.ensure(dir)) === url ? ok('devserver: reuses the running server') : bad('devserver: second start');
      D.tail(dir).includes('VITE v5.4.0') ? ok('devserver: keeps terminal output for error reports') : bad('devserver tail');
    } catch (e) { bad(`devserver: ${e.message}`); }
    D.stop(dir);
    await new Promise((r) => setTimeout(r, 800));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }

  // ---------- preview server ----------
  {
    const P = require(path.join(ai, 'src', 'preview.js'));
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-prev-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(dir, 'App.jsx'), 'const App = () => <h1/>;');
    P._setRoot(dir);
    const srv = http.createServer(P._handle);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    const get = (u) => new Promise((r) => http.get(base + u, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => r({ s: res.statusCode, t: res.headers['content-type'], b })); }));
    const idx = await get('/');
    idx.s === 200 && idx.b.includes('/__glazecode/reload') && idx.b.indexOf('__glazecode') < idx.b.indexOf('</body>') ? ok('preview: serves index.html with live reload') : bad(`preview index ${idx.s}`);
    const jsx = await get('/App.jsx');
    jsx.s === 200 && /javascript/.test(jsx.t) ? ok('preview: serves .jsx for React') : bad(`preview jsx ${jsx.s} ${jsx.t}`);
    idx.b.indexOf('/__glazecode/error') < idx.b.indexOf('<div id="root">') ? ok('preview: error reporter runs before the page') : bad('preview: reporter position');
    P.clearErrors();
    await new Promise((r) => { const q = http.request(base + '/__glazecode/error', { method: 'POST' }, (s) => { s.resume(); s.on('end', r); }); q.end('ReferenceError: Dogs is not defined'); });
    const got = P.takeErrors();
    got[0] === 'ReferenceError: Dogs is not defined' ? ok('preview: page errors reach Glazecode') : bad(`preview errors: ${JSON.stringify(got)}`);
    const esc = await get('/..%2F..%2Fwindows%2Fwin.ini');
    esc.s === 403 || esc.s === 404 ? ok('preview: refuses files outside the project') : bad(`preview escape ${esc.s}`);
    // proxy mode (Vite): HTML gets the reporter, assets and websockets pass through
    const net = require('net');
    const vite = http.createServer((q, s) => {
      if (q.url === '/') { s.writeHead(200, { 'Content-Type': 'text/html' }); s.end('<html><head></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>'); return; }
      s.writeHead(200, { 'Content-Type': 'text/javascript' }); s.end('/* main */');
    });
    vite.on('upgrade', (q, sock) => { sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); sock.on('data', (d) => sock.write(d)); });
    await new Promise((r) => vite.listen(0, '127.0.0.1', r));
    P._setDev(`http://127.0.0.1:${vite.address().port}/`);
    srv.on('upgrade', (q, s, h) => require(path.join(ai, 'src', 'preview.js'))._upgrade(q, s, h));
    const pv = await get('/');
    pv.b.includes('/__glazecode/error') && pv.b.includes('/src/main.jsx') ? ok('preview: proxies the Vite dev server and adds the error reporter') : bad(`proxy html: ${pv.s} ${pv.b.slice(0, 80)}`);
    (await get('/src/main.jsx')).b === '/* main */' ? ok('preview: proxies Vite modules unchanged') : bad('proxy module');
    const echo = await new Promise((resolve) => {
      const s = net.connect(srv.address().port, '127.0.0.1', () => s.write('GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));
      let buf = '';
      s.on('data', (d) => { buf += d; if (buf.includes('101') && !buf.includes('ping')) s.write('ping'); if (buf.includes('ping')) { s.destroy(); resolve(true); } });
      setTimeout(() => { s.destroy(); resolve(false); }, 3000);
    });
    echo ? ok('preview: hot-reload websocket passes through') : bad('proxy websocket');
    P._setDev(null);
    vite.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---- chat history store
  {
    const chats = require('../ai/src/chats');
    const expect = (c, m) => (c ? ok(m) : bad(m));
    const mem = new Map();
    const state = { get: (k) => mem.get(k), update: async (k, v) => { mem.set(k, v); } };
    await chats.put(state, { id: 'a', messages: [{ role: 'assistant', content: 'hi' }], projectRoot: null });
    expect(chats.list(state).length === 0, 'chats: a chat with no question is not kept');
    await chats.put(state, { id: 'a', messages: [{ role: 'user', content: 'make a website about dogs please' }, { role: 'assistant', content: 'ok' }], projectRoot: 'C:/p/dogs' });
    await new Promise((r) => setTimeout(r, 5));
    await chats.put(state, { id: 'b', messages: [{ role: 'user', display: 'second chat', content: 'second chat + context' }], projectRoot: null });
    const l = chats.list(state);
    expect(l.length === 2 && l[0].id === 'b' && l[1].title === 'make a website about dogs please', 'chats: newest first, titled by first question');
    expect(l[0].title === 'second chat', 'chats: title uses what the user typed, not the added context');
    await chats.put(state, { id: 'a', messages: [{ role: 'user', content: 'make a website about dogs please' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'more' }], projectRoot: 'C:/p/dogs' });
    expect(chats.list(state)[0].id === 'a' && chats.list(state).length === 2, 'chats: updating moves it to the top without duplicating');
    await chats.remove(state, 'a');
    expect(chats.list(state).map((c) => c.id).join() === 'b', 'chats: delete');
    for (let i = 0; i < 50; i++) await chats.put(state, { id: 'x' + i, messages: [{ role: 'user', content: 'q' + i }] });
    expect(chats.list(state).length === 40, 'chats: keeps at most 40');
    expect(chats.titleOf([{ role: 'user', content: 'x'.repeat(200) }]).length === 68, 'chats: long titles shortened');
    expect(chats.ago(Date.now() - 3 * 3600e3) === '3 h ago', 'chats: relative time');
  }


  // ---- settings page
  {
    const expect = (c, m) => (c ? ok(m) : bad(m));
    const pkgj = JSON.parse(fs.readFileSync(path.join(ai, 'package.json'), 'utf8'));
    const props = (Array.isArray(pkgj.contributes.configuration) ? pkgj.contributes.configuration[0] : pkgj.contributes.configuration).properties;
    const src = fs.readFileSync(path.join(ai, 'src', 'settings.js'), 'utf8');
    const keys = [...src.match(/const KEYS = \{([\s\S]*?)\n\};/)[1].matchAll(/^\s*'?([\w.]+)'?:/gm)].map((m) => m[1]);
    const missing = keys.filter((k) => !props['glazecode.' + k]);
    expect(keys.length > 15 && !missing.length, 'settings: every setting on the page exists' + (missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''));
    const page = fs.readFileSync(path.join(ai, 'media', 'settings.js'), 'utf8');
    const used = [...page.matchAll(/key: '([\w.]+)'/g)].map((m) => m[1]);
    expect(used.every((k) => keys.includes(k)), 'settings: page only writes allowed settings');
    for (const k of Object.keys(props)) {
      const enumOk = !props[k].enum || props[k].enum.includes(props[k].default);
      if (!enumOk) bad('settings: default of ' + k + ' is not one of its options');
    }
    ok('settings: defaults match their options');
  }

  // ---------- local AI setup: hardware rating and a fake Ollama ----------
  const expect = (c, m) => (c ? ok(m) : bad(m));
  {
    console.log('\nLocal AI setup');
    const http = require('http');
    const pulls = [];
    const fake = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.13.0' }));
        if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:1.5b', size: 986000000 }] }));
        if (req.url === '/api/pull') {
          pulls.push(JSON.parse(body).model);
          res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n');
          res.write(JSON.stringify({ status: 'pulling', digest: 'sha256:a', total: 1000, completed: 400 }) + '\n');
          res.write(JSON.stringify({ status: 'pulling', digest: 'sha256:b', total: 1000, completed: 1000 }) + '\n');
          return res.end(JSON.stringify({ status: 'success' }) + '\n');
        }
        if (req.url === '/api/create') { res.statusCode = 400; return res.end('{"error":"unknown"}'); }
        res.statusCode = 404; res.end();
      });
    });
    await new Promise((r) => fake.listen(0, '127.0.0.1', r));
    process.env.GLAZECODE_TEST_OLLAMA = `http://127.0.0.1:${fake.address().port}`;
    delete require.cache[require.resolve('../ai/src/localai')];
    const L = require('../ai/src/localai');
    try {
      expect(L.gpuKind('NVIDIA GeForce RTX 3060') === 'nvidia' && L.gpuKind('AMD Radeon RX 7800 XT') === 'amd', 'gpu: RTX and RX 7000 count as AI-capable');
      expect(L.gpuKind('Radeon RX 570 Series') === 'unsupported' && L.gpuKind('Intel(R) UHD Graphics 620') === 'integrated', 'gpu: RX 570 and Intel UHD are not used for AI');
      const hw = (ram, cores, vram, disk = 200) => ({ ram, cores, gpu: vram ? { name: 'GPU', vram } : null, disk });
      const strong = L.recommend(hw(32, 16, 12));
      expect(strong.verdict === 'strong' && strong.recommended === 'qwen2.5-coder:14b' && strong.autocomplete, 'rating: 12 GB graphics card gets the 14B model, autocomplete on');
      const basic = L.recommend(hw(32, 16, 0));
      expect(basic.verdict === 'basic' && basic.recommended === 'qwen2.5-coder:3b' && !basic.autocomplete, 'rating: no usable graphics card gets 3B and an honest "basic" verdict');
      const weak = L.recommend(hw(4, 4, 0));
      expect(weak.verdict === 'weak' && weak.recommended === null && weak.models.every((m) => m.rating === 'toobig'), 'rating: a 4 GB PC is told the truth, no local model');
      const full = L.recommend(hw(32, 16, 24, 6));
      expect(full.models.find((m) => m.id === 'qwen2.5-coder:7b').rating === 'nodisk' && full.recommended === 'qwen2.5-coder:3b', 'rating: models that do not fit on the disk are not offered');
      const st = await L.status();
      expect(st.running && st.version === '0.13.0' && st.models[0].id === 'qwen2.5-coder:1.5b', 'ollama: status reads version and downloaded models');
      const seen = [];
      await L.pull('qwen2.5-coder:3b', (p) => seen.push(p));
      const last = seen[seen.length - 1];
      expect(pulls[0] === 'qwen2.5-coder:3b' && last.done === 2000 && last.total === 2000, 'ollama: pull adds up progress over all layers');
      expect(await L.tune('qwen2.5-coder:3b', 8192) === 'qwen2.5-coder:3b', 'ollama: older Ollama without create falls back to the plain model');
      const cs = L.connectSettings('m', basic);
      expect(cs.baseUrl.endsWith('/v1') && cs.apiType === 'openai' && cs['autocomplete.enabled'] === false, 'connect: settings point at Ollama, autocomplete off on slow PCs');
      expect(L.CLOUD.every((p) => /^https:\/\//.test(p.baseUrl) && /^https:\/\//.test(p.keyUrl)), 'cloud: every provider uses https');
      expect(L.sortModels(L.CLOUD.find((p) => p.id === 'anthropic'), ['claude-haiku', 'claude-opus-x', 'claude-sonnet-x'])[0] === 'claude-sonnet-x', 'cloud: suggested model comes first');
      const settingsSrc = fs.readFileSync(path.join(__dirname, '..', 'ai', 'src', 'settings.js'), 'utf8');
      expect(/listModels\(p\.apiType, p\.baseUrl, key\.trim\(\), \{\}\)/.test(settingsSrc) && /dropExtraHeaders/.test(settingsSrc), 'cloud: old server headers are never sent to a new provider');
    } catch (e) {
      bad(`unexpected: ${e.stack}`);
    } finally {
      fake.close();
      delete process.env.GLAZECODE_TEST_OLLAMA;
    }
  }

  console.log(failed ? `\n${failed} problem(s) found` : '\nAll checks passed');
  process.exit(failed ? 1 : 0);
})();
