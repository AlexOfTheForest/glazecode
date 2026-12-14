// GitHub Copilot: use a Copilot plan (Free, Pro, Pro+ or the free one for students) instead of an API key.
// It goes through GitHub's official Copilot SDK, which needs a ~230 MB runtime. Glazecode doesn't ship it:
// the first time someone picks Copilot, the exact versions below are downloaded from the npm registry,
// checked against their SHA-512 hashes and unpacked into Glazecode's own storage folder.
// The runtime (copilot-runtime.exe, signed by GitHub) runs as a separate process, with its own tools turned
// off: it only answers, Glazecode's agent does the file work as with every other model.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const log = require('./log');

const ID = 'https://api.githubcopilot.com#copilot'; // the connection's address in the model menu
const SDK = '2.0.12';
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';
const PACKAGES = [
  ['@microsoft/copilot-sdk', SDK, 'sha512-RyAjSWben33+QpxSL4XLk+8dIlwSOnKMhwUSOCaJKANPtx+/rymVkqinCVQCri4HLNmfmYT4WXIdacmbCTI7Yw=='],
  ['zod', '4.6.7', 'sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg=='],
  ['lossless-json', '4.3.3', 'sha512-FGFrGArHsv7BRiYOf37ZRieT9HlKw+Kpu9HvtpYjcoOEo8lqNkjny8A2YAfWNWWQC+9pcLIrLZ+IviKJhaHwGQ=='],
  ['vscode-jsonrpc', '10.0.0', 'sha512-USSfxg0vDIpTQqlQBGxF3mBARyoS8cU7LHLpbYNh6dOJt32dlskxPWB0Irrh5TllTmyf7oNLAvqDqzklbwwnpA=='],
  ARCH === 'arm64'
    ? ['@microsoft/copilot-sdk-win32-arm64', SDK, 'sha512-31Intj9gvPSUBLKx9HnWjIFVM16p57CFb8gVIGSv7CWUzzZVE6+bx3Z7BfStEjv5OGv40OdZudg+bmdH/aGQHw==']
    : ['@microsoft/copilot-sdk-win32-x64', SDK, 'sha512-k/44oZSDtH0/z7P7zbChbRSnmCB50F6mRhJV9+FuyyuYECtuDFevqHG7XEc0p9rFVLmpCNHqHITyKDf4TgdBAQ=='],
]; // koffi is left out on purpose: the SDK only needs it to load the runtime in-process, and we start it as its own process
const DOWNLOAD_MB = ARCH === 'arm64' ? 90 : 95;
const REGISTRY = 'https://registry.npmjs.org';
const TOKEN = 'glazecode.copilot.token'; // only when someone pastes a token instead of signing in
const USAGE_URL = 'https://github.com/settings/copilot/features';
const IDLE_MS = 10 * 60 * 1000;

let context;
function init(ctx) { context = ctx; }
/** The pinned add-on packages are the Windows ones. */
const supported = () => process.platform === 'win32';

const home = () => path.join(context.globalStorageUri.fsPath, 'copilot');
const dir = () => path.join(home(), SDK);
const modules = () => path.join(dir(), 'node_modules');
const runtimeExe = () => path.join(modules(), `@microsoft/copilot-sdk-win32-${ARCH}`, 'prebuilds', `win32-${ARCH}`, 'copilot-runtime.exe');
const installed = () => { try { return fs.existsSync(path.join(dir(), 'ready.json')) && fs.existsSync(runtimeExe()); } catch { return false; } };

class SignInNeeded extends Error {
  constructor(msg) { super(msg || 'Sign in to GitHub to use Copilot: Settings → AI setup → GitHub Copilot.'); this.name = 'SignInNeeded'; this.status = 401; this.plan = true; this.signInLabel = 'Sign in to GitHub'; }
}

// ---------- download and unpack ----------

const tarballUrl = (name, version) => `${REGISTRY}/${name}/-/${name.split('/').pop()}-${version}.tgz`;

/** Download one package to `file`, checking its SHA-512 on the way. */
async function download(name, version, integrity, file, onBytes, signal) {
  const url = tarballUrl(name, version);
  const entry = log.start({ purpose: 'Copilot add-on download', method: 'GET', url, headers: {} });
  try {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`npm registry answered ${res.status} for ${name}`);
    const hash = crypto.createHash('sha512');
    const fd = fs.openSync(file, 'w');
    let size = 0;
    try {
      for await (const chunk of res.body) {
        hash.update(chunk);
        fs.writeSync(fd, chunk);
        size += chunk.length;
        onBytes(chunk.length);
      }
    } finally { fs.closeSync(fd); }
    if (`sha512-${hash.digest('base64')}` !== integrity) throw new Error(`${name} ${version} doesn't match its published checksum, so it was not used.`);
    log.finish(entry, { status: res.status, response: `${(size / 1e6).toFixed(1)} MB, checksum ok` });
  } catch (e) {
    log.finish(entry, { error: e.name === 'AbortError' ? 'cancelled' : e.message });
    throw e;
  }
}

/** Unpack an npm .tgz into `dest`, dropping the "package/" folder every npm tarball starts with. */
function untar(file, dest) {
  const root = path.resolve(dest);
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let left = 0, pad = 0, fd = null, meta = null, nextName = '';
    const str = (b, at, n) => { const s = b.subarray(at, at + n); const z = s.indexOf(0); return s.toString('utf8', 0, z < 0 ? n : z); };
    const target = (name) => {
      const rel = name.replace(/\\/g, '/').replace(/^[^/]*\//, '');
      const p = path.resolve(root, rel);
      if (!rel || (p !== root && !p.startsWith(root + path.sep))) throw new Error(`Refusing to unpack ${name}: it points outside the add-on folder.`);
      return p;
    };
    const header = (h) => {
      const type = String.fromCharCode(h[156] || 48);
      const size = parseInt(str(h, 124, 12).trim() || '0', 8);
      let name = str(h, 0, 100);
      if (str(h, 257, 5) === 'ustar' && h[345]) name = `${str(h, 345, 155)}/${name}`;
      if (nextName) { name = nextName; nextName = ''; }
      left = size; pad = (512 - (size % 512)) % 512;
      if (type === 'L' || type === 'x') { meta = { type, parts: [] }; return; }
      meta = null;
      if (type === '0' || type === '\0' || type === '7') {
        const p = target(name);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fd = fs.openSync(p, 'w');
        if (!size) { fs.closeSync(fd); fd = null; }
      } else if (type === '5') {
        fs.mkdirSync(target(name), { recursive: true });
      } // links and other kinds are skipped: npm packages don't need them
    };
    const endMeta = () => {
      const text = Buffer.concat(meta.parts).toString('utf8');
      if (meta.type === 'L') nextName = text.replace(/\0+$/, '');
      else { const m = text.match(/\d+ path=([^\n]*)\n/); if (m) nextName = m[1]; }
      meta = null;
    };
    const gunzip = zlib.createGunzip();
    gunzip.on('data', (chunk) => {
      try {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        for (;;) {
          if (left > 0) {
            if (!buf.length) break;
            const n = Math.min(left, buf.length);
            if (fd !== null) fs.writeSync(fd, buf, 0, n);
            else if (meta) meta.parts.push(Buffer.from(buf.subarray(0, n)));
            buf = buf.subarray(n); left -= n;
            if (left === 0) { if (fd !== null) { fs.closeSync(fd); fd = null; } if (meta) endMeta(); }
            continue;
          }
          if (pad > 0) { const n = Math.min(pad, buf.length); buf = buf.subarray(n); pad -= n; if (pad > 0) break; continue; }
          if (buf.length < 512) break;
          const h = buf.subarray(0, 512);
          buf = buf.subarray(512);
          if (h.every((b) => b === 0)) continue; // end-of-archive blocks
          header(h);
        }
      } catch (e) { gunzip.destroy(e); }
    });
    gunzip.on('end', () => { if (fd !== null) fs.closeSync(fd); resolve(); });
    gunzip.on('error', (e) => { if (fd !== null) try { fs.closeSync(fd); } catch { /* already closed */ } reject(e); });
    fs.createReadStream(file).pipe(gunzip);
  });
}

/**
 * Download, check and unpack the add-on. `progress(done, total)` gets byte counts.
 * Safe to call again after a failure or cancel: it starts over in a clean folder.
 */
async function install(progress = () => {}, signal) {
  if (installed()) return;
  const target = dir();
  const tmp = `${target}.partial`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, 'node_modules'), { recursive: true });
  const total = DOWNLOAD_MB * 1e6;
  let done = 0;
  try {
    for (const [name, version, integrity] of PACKAGES) {
      const file = path.join(tmp, `${name.replace('/', '__')}.tgz`);
      await download(name, version, integrity, file, (n) => { done += n; progress(Math.min(done, total), total); }, signal);
      if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { name: 'AbortError' });
      await untar(file, path.join(tmp, 'node_modules', name));
      fs.rmSync(file, { force: true });
    }
    fs.writeFileSync(path.join(tmp, 'ready.json'), JSON.stringify({ sdk: SDK, arch: ARCH, packages: PACKAGES.map(([n, v]) => `${n}@${v}`), at: new Date().toISOString() }, null, 2));
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  // older add-on versions are no longer needed
  for (const old of fs.readdirSync(home())) if (old !== SDK && !old.startsWith('state')) fs.rmSync(path.join(home(), old), { recursive: true, force: true });
}

async function uninstall() {
  await stop();
  fs.rmSync(home(), { recursive: true, force: true });
}

// ---------- GitHub sign-in ----------

/** The GitHub token Copilot runs on: a pasted token if there is one, else the editor's GitHub sign-in. */
async function githubToken(create) {
  const pasted = await context.secrets.get(TOKEN);
  if (pasted) return pasted;
  // The GitHub panel signs in with these scopes; reuse that sign-in so there's no second prompt.
  for (const scopes of [['repo', 'read:user'], ['read:user']]) {
    try {
      const s = await vscode.authentication.getSession('github', scopes, { silent: true });
      if (s) return s.accessToken;
    } catch { /* not signed in with these scopes */ }
  }
  if (!create) return '';
  const s = await vscode.authentication.getSession('github', ['read:user'], { createIfNone: true });
  return s ? s.accessToken : '';
}

async function storeToken(tok) {
  if (tok) await context.secrets.store(TOKEN, tok);
  else await context.secrets.delete(TOKEN);
  await stop();
}

// ---------- the runtime ----------

let client = null, clientToken = '', starting = null, idleTimer = null;

function sdk() {
  if (!installed()) throw Object.assign(new Error('The Copilot add-on isn\'t set up yet: Settings → AI setup → GitHub Copilot.'), { plan: true });
  return require(path.join(modules(), '@microsoft', 'copilot-sdk'));
}

/** A started client for the current GitHub sign-in. The runtime stops again after a while without use. */
async function ready() {
  const tok = await githubToken(false);
  if (!tok) throw new SignInNeeded();
  if (client && clientToken !== tok) await stop();
  if (!client) {
    starting = starting || (async () => {
      const { CopilotClient, RuntimeConnection } = sdk();
      const state = path.join(home(), 'state');
      fs.mkdirSync(state, { recursive: true });
      const c = new CopilotClient({
        mode: 'empty', // nothing is on unless asked for: no tools, no memory, no cross-session store
        runtime: RuntimeConnection.forSpawnedStdio({
          path: runtimeExe(),
          baseDirectory: state,
          workingDirectory: state,
          // a clean environment: no stray tokens from the shell, and Copilot's own telemetry off
          env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, COPILOT_TELEMETRY_DISABLED: 'true', COPILOT_DISABLE_KEYTAR: '1' },
        }),
        github: { token: tok },
        observability: { logLevel: 'error' },
      });
      await c.start();
      client = c; clientToken = tok;
    })().finally(() => { starting = null; });
    await starting;
  }
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { stop(); }, IDLE_MS);
  return client;
}

async function stop() {
  clearTimeout(idleTimer);
  const c = client;
  client = null; clientToken = '';
  if (c) await c.stop().catch(() => {});
}

/** The models this Copilot plan can use, best first, with how many premium requests each answer costs. */
async function listModels() {
  const entry = log.start({ purpose: 'list models', method: 'RPC', url: 'copilot: models.list', headers: {} });
  try {
    const c = await ready();
    const models = (await c.listModels()).filter((m) => !m.utility && (!m.policy || m.policy.state !== 'disabled'));
    const out = models.map((m) => ({ id: m.id, name: m.name || m.id, cost: m.billing && typeof m.billing.multiplier === 'number' ? m.billing.multiplier : null }));
    log.finish(entry, { status: 'ok', response: out.map((m) => `${m.id}${m.cost !== null ? ` (×${m.cost})` : ''}`).join('\n') });
    return out;
  } catch (e) {
    const err = explain(e);
    log.finish(entry, { error: err.message });
    throw err;
  }
}

/**
 * The SDK keeps the conversation inside its own session; Glazecode keeps its own history and
 * sends the whole of it each time, so earlier turns go into one prompt ahead of the new message.
 */
function prompt(messages) {
  const turns = messages.filter((m) => m.role !== 'system');
  const last = turns[turns.length - 1];
  const earlier = turns.slice(0, -1);
  const extra = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  if (!earlier.length && !extra) return last ? String(last.content) : '';
  const lines = [];
  if (extra) lines.push(extra, '');
  if (earlier.length) {
    lines.push('The conversation so far:', '');
    for (const m of earlier) lines.push(`<${m.role}>`, String(m.content), `</${m.role}>`, '');
    lines.push('Reply to this new message from the user:', '');
  }
  if (last) lines.push(String(last.content));
  return lines.join('\n');
}

/** Turn an SDK error or session.error event into a message people can act on. */
function explain(e) {
  if (e && (e.name === 'SignInNeeded' || e.plan)) return e;
  const type = (e && (e.errorType || (e.data && e.data.errorType))) || '';
  const code = (e && (e.errorCode || (e.data && e.data.errorCode))) || '';
  const text = String((e && e.message) || e || '');
  let err;
  if (type === 'authentication' || /not authenticated|no_account|bad credentials|401/i.test(text)) {
    err = new SignInNeeded('GitHub didn\'t accept the sign-in for Copilot. Check that your account has Copilot (github.com/settings/copilot), then sign in again.');
  } else if (type === 'rate_limit' || /rate.?limit/i.test(code)) {
    err = new Error('Copilot is rate-limiting your account for a moment. Wait a little, or pick another model.');
    err.retryable = true;
  } else if (type === 'quota' || type === 'session_limits' || /quota|premium|credit|402/i.test(`${code} ${text}`)) {
    err = new Error(`You've used up your Copilot allowance for now. See ${USAGE_URL}`);
  } else {
    err = new Error(text || 'Copilot reported an error.');
    err.retryable = type === 'capacity' || /ECONNRESET|ETIMEDOUT|network/i.test(text);
  }
  err.plan = true;
  err.code = code;
  return err;
}

/** Stream one answer. Yields text chunks; a reasoning model's thinking comes wrapped in <think>. */
async function* stream({ model, system, messages, signal, onFinish }) {
  const c = await ready();
  const session = await c.createSession({
    model,
    systemMessage: { mode: 'replace', content: system || 'You are a helpful coding assistant.' },
    tools: { availableTools: [] },
    events: { streaming: true },
    github: { telemetryEnabled: false },
    state: { enableCrossSessionStore: false },
  }).catch((e) => { throw explain(e); });

  const queue = [];
  let wake = null, done = false, failure = null;
  const push = (item) => { queue.push(item); if (wake) { wake(); wake = null; } };
  const offs = [
    session.on('assistant.reasoning_delta', (ev) => push({ think: ev.data.deltaContent || '' })),
    session.on('assistant.message_delta', (ev) => push({ text: ev.data.deltaContent || '' })),
    session.on('session.error', (ev) => { failure = explain(ev.data || ev); push(null); }),
    session.on('session.idle', () => { done = true; push(null); }),
  ];
  const abort = () => { session.abort().catch(() => {}); failure = Object.assign(new Error('Stopped.'), { name: 'AbortError' }); push(null); };
  if (signal) { if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true }); }

  let thinking = false, any = false;
  try {
    await session.send({ prompt: prompt(messages) });
    for (;;) {
      if (!queue.length) await new Promise((r) => { wake = r; });
      const item = queue.shift();
      if (item === null) {
        if (failure) throw failure;
        if (done) break;
        continue;
      }
      if (item.think) {
        if (any) continue;
        if (!thinking) { thinking = true; yield '<think>'; }
        yield item.think;
      } else if (item.text) {
        if (thinking) { thinking = false; yield '</think>\n'; }
        any = true;
        yield item.text;
      }
    }
    if (onFinish) onFinish('stop');
  } finally {
    if (signal) signal.removeEventListener('abort', abort);
    for (const off of offs) if (typeof off === 'function') off();
    const sid = session.sessionId;
    await session.disconnect().catch(() => {});
    await c.deleteSession(sid).catch(() => {}); // Glazecode keeps its own chats; don't pile up copies
  }
}

async function status() {
  let signedIn = false;
  try { signedIn = !!(await githubToken(false)); } catch { /* no secret storage */ }
  return { installed: installed(), signedIn, pasted: !!(await context.secrets.get(TOKEN).catch(() => '')), sizeMB: DOWNLOAD_MB };
}

module.exports = { supported, init, ID, USAGE_URL, DOWNLOAD_MB, PACKAGES, installed, install, download, uninstall, githubToken, storeToken, listModels, stream, stop, status, prompt, explain, untar, SignInNeeded };
