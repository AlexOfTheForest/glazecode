// Runs Glazecode's Agent on a folder without the editor, to see what it really does with a request:
//   node build/agent-run.js <folder> "<request>" --url http://127.0.0.1:11434/v1 --model qwen2.5-coder:7b
//   node build/agent-run.js <folder> "<request>" --script answers.json     (a list of answers instead of a model)
// --look also opens the finished page in a browser, --shots <folder> keeps the pictures, --deep lets the model think longer.
// Questions the AI asks first get the first answer it offers, or the one given with --reply "<text>".
// It changes the files in that folder and runs the commands the AI asks for (not the ones marked careful), so use a copy.
// A key, if the server needs one, comes from the environment variable GLAZECODE_KEY.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const Module = require('module');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? '' : args.splice(i, 2)[1] || ''; };
const url = opt('url');
const model = opt('model') || 'scripted';
const scriptFile = opt('script');
const context = Number(opt('context')) || 60000;
const shotsDir = opt('shots');
const reply = opt('reply');
const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 && !!args.splice(i, 1); };
const look = flag('look') || !!shotsDir;
const deep = flag('deep');
const undo = flag('undo'); // goes back to before the request when everything is done, as /restore does
const [folder, request] = args;
if (!folder || !request || (!url && !scriptFile)) {
  console.log('node build/agent-run.js <folder> "<request>" --url <server>/v1 --model <name> [--context 60000]\nnode build/agent-run.js <folder> "<request>" --script answers.json');
  process.exit(2);
}
const root = path.resolve(folder);
// taken out of the environment, so nothing the AI writes and runs can read it
const key = process.env.GLAZECODE_KEY || '';
delete process.env.GLAZECODE_KEY;

// ---------- just enough of the editor ----------
const settings = {
  apiType: 'openai', baseUrl: url, chatModel: model, maxTokens: 4096, maxContextChars: context,
  'agent.commands': 'auto', 'agent.autoPreview': false, 'index.enabled': false, 'log.saveToDisk': false,
  'agent.look': look, deepThinking: deep,
};
const docs = new Map();
class Doc {
  constructor(p) { this.uri = { fsPath: p, scheme: 'file' }; this.text = fs.readFileSync(p, 'utf8'); }
  getText() { return this.text; }
  get lineCount() { return this.text.split('\n').length; }
  async save() { fs.writeFileSync(this.uri.fsPath, this.text); return true; }
}
const any = () => new Proxy(function () { return { dispose() {} }; }, { get: (f, k) => (k === 'prototype' ? {} : k === Symbol.iterator || k === 'then' ? undefined : any()) });
const wrap = (o) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : any()) });
const vscode = wrap({
  EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} },
  Uri: wrap({ file: (p) => ({ fsPath: p, scheme: 'file', toString: () => p }) }),
  Range: class {}, WorkspaceEdit: class { replace(u, r, text) { this.at = u; this.text = text; } },
  DiagnosticSeverity: { Error: 0 }, ViewColumn: { One: 1 }, TextEditorRevealType: {}, ConfigurationTarget: { Global: 1 },
  languages: wrap({ getDiagnostics: () => [] }),
  window: wrap({ visibleTextEditors: [], activeTextEditor: undefined, tabGroups: { all: [] }, showTextDocument: async () => ({}), createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }) }),
  workspace: wrap({
    isTrusted: true, textDocuments: [], workspaceFolders: [{ uri: { fsPath: root } }],
    getConfiguration: () => ({ get: (k, d) => (k in settings ? settings[k] : d), update: async () => {} }),
    asRelativePath: (u) => path.relative(root, u.fsPath || u).replace(/\\/g, '/'),
    openTextDocument: async (u) => { if (!docs.has(u.fsPath)) docs.set(u.fsPath, new Doc(u.fsPath)); return docs.get(u.fsPath); },
    applyEdit: async (e) => { docs.get(e.at.fsPath).text = e.text; return true; },
    fs: {
      rename: async (a, b) => fs.renameSync(a.fsPath, b.fsPath),
      delete: async (a) => fs.rmSync(a.fsPath, { recursive: true }),
      writeFile: async (a, b) => fs.writeFileSync(a.fsPath, b),
      readFile: async (a) => fs.readFileSync(a.fsPath),
    },
  }),
});
const load = Module._load;
Module._load = function (req, ...rest) { return req === 'vscode' ? vscode : load.call(this, req, ...rest); };

const src = (f) => path.join(__dirname, '..', 'ai', 'src', f);
const log = require(src('log.js'));
const providers = require(src('providers.js'));
const store = { get: () => undefined, update: async () => {} };
const ctx = { globalState: store, workspaceState: store, subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: path.join(os.tmpdir(), 'glazecode-agent-run') }, secrets: { get: async () => key, store: async () => {}, delete: async () => {} } };
log.init(ctx);
providers.init(ctx);
const { ChatViewProvider } = require(src('chat.js'));

/** A server that gives the answers from a file, one per request, and keeps what it was asked. */
function scripted(file) {
  const all = JSON.parse(fs.readFileSync(file, 'utf8')); // a list of answers, or { answers, model: { context_length, … } }
  const answers = Array.isArray(all) ? all : Object.assign(all.answers, { model: all.model });
  const asked = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: model, ...(answers.model || {}) }] })); return; }
      asked.push(JSON.parse(body));
      const next = answers.length ? answers.shift() : 'There is nothing left to do.';
      const a = typeof next === 'string' ? { text: next } : next; // { text, cut: true } ends at the token limit
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const t of a.text.match(/[\s\S]{1,40}/g) || []) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: a.cut ? 'length' : 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((ok) => { server.listen(0, '127.0.0.1', () => ok({ asked, answers, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => { server.closeAllConnections(); server.close(); } })); });
}

(async () => {
  const fake = scriptFile ? await scripted(scriptFile) : null;
  if (fake) settings.baseUrl = fake.url;
  const chat = new ChatViewProvider(ctx);
  chat.mode = 'agent';
  chat.includeEditor = false;
  if (fake) chat.settleMs = 0;
  let requests = 0;
  let waiting = null;
  chat.post = (m) => {
    if (m.type === 'start' || m.type === 'planStart') requests++;
    const line = m.type === 'plan' && m.plan && m.plan.state === 'running' && m.plan.index === 0 && m.plan.steps[0].status === 'active' ? `plan: ${m.plan.steps.map((s, i) => `${i + 1}. ${s.text}`).join(' / ')}`
      : m.type === 'user' ? `> ${m.text}`
        : m.type === 'fileDone' ? `wrote ${m.path} +${m.added} -${m.removed}`
          : m.type === 'notice' ? `note: ${m.text}`
            : m.type === 'error' ? `ERROR: ${m.message}`
              : m.type === 'cmdStart' ? 'running a command…'
                : m.type === 'cmdEnd' ? m.text
                  : m.type === 'devStatus' ? `check: ${m.text}` : '';
    if (line) console.log(line);
    if (m.type === 'understood') console.log(`understood: ${m.lines.join(' / ')}`);
    if (m.type === 'ask') {
      const say = reply || m.questions.map((q) => `${q.q} ${q.options[0] || 'You decide.'}`).join('\n');
      console.log(`asks: ${m.questions.map((q) => q.q).join(' / ')} -> ${say}`);
      waiting = new Promise((done) => setTimeout(() => chat.send(say).then(done, done), 50)).then(() => { waiting = null; });
    }
    if (m.type === 'looked' && shotsDir) {
      fs.mkdirSync(shotsDir, { recursive: true });
      for (const s of m.shots) fs.writeFileSync(path.join(shotsDir, `${s.label}.png`), Buffer.from(s.url.split(',')[1], 'base64'));
    }
    if (m.type === 'cmdAsk') setImmediate(() => chat.pendingCommands && chat.skipCommand(chat.pendingCommands));
  };
  await chat.send(request);
  // commands, and what the model does with their output, go on after send() is back
  for (let quiet = 0; quiet < 5;) {
    await new Promise((r) => setTimeout(r, 100));
    quiet = waiting || chat.busy || chat.pendingCommands || chat.checking ? 0 : quiet + 1;
  }
  if (undo) {
    const points = require(src('restore.js')).list(root);
    if (points.length) await chat.restoreTo(root, points[0], { sure: true });
  }
  const plan = chat.plan ? `plan ${chat.plan.state}` : 'no plan';
  console.log(`finished: ${chat.lastOutcome}, ${plan}, ${chat.unproven ? 'not proven by a test' : 'nothing left to prove'}, ${requests} answers`);
  if (fake) { if (process.env.GLAZECODE_ASKED) fs.writeFileSync(process.env.GLAZECODE_ASKED, JSON.stringify(fake.asked)); fake.close(); }
  process.exit(chat.lastOutcome === 'ok' ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });

