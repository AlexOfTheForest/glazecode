// The project's own way to show that a change works: its tests or its check script.
// This only finds the command. It runs like every other command in the chat, with the user's OK (see commands.js).
'use strict';
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const langs = require('./langs');

const read = (root, rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return ''; } };
// a script that waits for changes, or npm's placeholder, never ends or proves nothing
const ENDLESS = /--watch(?!All=false)|\bwatch\b|react-scripts test|no test specified|\bnodemon\b|--ui\b/i;

/** { cmd, why } for the project in `root`, whose files are `list`, or null when it has no tests or check of its own. */
function command(root, list) {
  const files = new Set(list || []);
  const some = (re) => [...files].some((f) => re.test(f));
  const why = (what) => `Glazecode's own check after the change: ${what}`;
  if (files.has('package.json')) {
    let pkg = {};
    try { pkg = JSON.parse(read(root, 'package.json')) || {}; } catch { /* broken: the error check says so */ }
    const scripts = pkg.scripts || {};
    const name = ['test', 'check', 'typecheck', 'type-check', 'lint'].find((n) => typeof scripts[n] === 'string' && scripts[n].trim() && !ENDLESS.test(scripts[n]));
    const needs = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0;
    if (name && (!needs || fs.existsSync(path.join(root, 'node_modules')))) {
      return { cmd: name === 'test' ? 'npm test' : `npm run ${name}`, why: why(`runs this project's "${name}" script`) };
    }
  }
  if (files.has('Cargo.toml') && some(/\.rs$/)) return { cmd: 'cargo test', why: why('builds the project and runs its Rust tests') };
  if (files.has('go.mod') && some(/_test\.go$/)) return { cmd: 'go test ./...', why: why('runs the Go tests') };
  if (some(/(^|\/)[^/]*tests?[^/]*\.csproj$/i)) return { cmd: 'dotnet test', why: why('runs the .NET tests') };
  if (some(/(^|\/)(test_[^/]*|[^/]*_test)\.py$/)) {
    const pytest = files.has('pytest.ini') || some(/(^|\/)conftest\.py$/) || /pytest/i.test(`${read(root, 'requirements.txt')}${read(root, 'requirements-dev.txt')}${read(root, 'pyproject.toml')}${read(root, 'setup.cfg')}`);
    return { cmd: pytest ? 'python -m pytest -q' : 'python -m unittest discover', why: why('runs the Python tests') };
  }
  return null;
}

const TRY_SECONDS = 12;
const quote = (a) => (/[\s&()^]/.test(a) ? `"${a}"` : a);
/**
 * Nothing here tests the program, so the next best proof is that it starts: { cmd, why, seconds }, or null for programs
 * that can't be started like that (an engine, something that has to be built by hand first).
 */
function program(root, lang, list) {
  if (!lang || lang.engine || !lang.run || lang.id === 'other') return null;
  const tool = langs.tool(lang);
  if (!tool) return null;
  const ctx = { root, tool, files: langs.sources(list) };
  // Python's packages are installed by langs.commandEnv; what other languages need first would be a command of its own
  if (lang.id !== 'python' && lang.prepare && lang.prepare(ctx).length) return null;
  const run = lang.run(ctx);
  if (!run) return null;
  const cmd = run.map((a) => quote(path.isAbsolute(a) && a.startsWith(root) ? path.relative(root, a) : a)).join(' ');
  return { cmd, why: `Glazecode's own check after the change: starts the program and watches it for up to ${TRY_SECONDS} seconds`, seconds: TRY_SECONDS };
}

/**
 * A server that starts can still fall over at the first visitor. When the program takes its port from PORT, the trial start
 * asks it for the addresses the request names: { asks: [{ method, url, body }] }, or null. Only on this PC, only this program.
 */
function server(text, code) {
  if (!/\bPORT\b/.test(code) || !/\.listen\(|ListenAndServe|serve_forever|app\.run\(|uvicorn/.test(code)) return null;
  const asks = [];
  // GET and POST as written; DELETE, PUT and PATCH of /notes/<id> later get the id a POST answered with
  for (const m of String(text || '').matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[\w\-./]*)((?:<\w+>|:\w+|\{\w+\})?)(?![\w\-./<:{])(?:[^{}\n]{0,30}(\{[^{}\n]{2,200}\}))?/g)) {
    const withId = !!m[3];
    if (withId ? m[1] === 'POST' || !/\/$/.test(m[2]) : ['PUT', 'PATCH', 'DELETE'].includes(m[1])) continue;
    let body = '';
    if (m[4] && m[1] !== 'GET' && m[1] !== 'DELETE') {
      // "..." stands for any text: a real one tells more ("..." itself may be taken for nothing)
      try { body = JSON.stringify(JSON.parse(m[4]), (k, v) => (typeof v === 'string' && /^\s*(?:\.{3}|…|x+|text|string)\s*$/i.test(v) ? 'hello' : v)); } catch { continue; }
    } else if (m[1] === 'POST') continue;
    if (!asks.some((a) => a.method === m[1] && a.url === m[2] && a.body === body)) asks.push({ method: m[1], url: m[2], body, ...(withId ? { withId: true } : {}) });
  }
  const named = asks.length > 0;
  return { asks: (named ? asks : [{ method: 'GET', url: '/', body: '' }]).slice(0, 8), named };
}

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

/** One request to the program on this PC: what it said, in one line. */
const visit = (port, a) => new Promise((ok) => {
  let status = 0;
  let got = '';
  const said = (text, bad = false) => ok({ text: `${a.method} ${a.url}${a.body ? ` ${a.body}` : ''} -> ${text}`, bad, status, got });
  const req = http.request({ host: '127.0.0.1', port, path: a.url, method: a.method, headers: a.body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(a.body) } : {}, timeout: 4000 }, (res) => {
    let t = '';
    res.setEncoding('utf8');
    res.on('data', (d) => { if (t.length < 2000) t += d; });
    res.on('end', () => {
      status = res.statusCode;
      got = t;
      // content was sent and the program calls it wrong or missing: it most likely never read the body
      const refused = a.named && !!a.body && /"[^"]+"\s*:\s*"[^"]+"/.test(a.body) && [400, 422].includes(res.statusCode);
      if (refused) return said(`${res.statusCode} ${t.replace(/\s+/g, ' ').slice(0, 200)} (this request does send ${a.body}, but the program says it is wrong or missing: read the whole body first, with req.on('data') and req.on('end'), then JSON.parse it)`, true);
      const missing = a.named && [404, 405].includes(res.statusCode);
      // an id the program itself just gave out, and it can't find it: almost always text "1" compared with the number 1
      const lost = a.withId && res.statusCode === 404 ? ` (${a.url} uses the id the program answered with just before, so it must be found. The id in the address is text: compare with Number(id) or String(note.id))` : '';
      said(`${res.statusCode} ${t.replace(/\s+/g, ' ').slice(0, 200)}${lost || (missing ? ` (the request says ${a.method} ${a.url} exists, but the program has no answer for exactly this method and address)` : '')}`, res.statusCode >= 500 || missing);
    });
    res.on('error', () => said('the connection broke off', true));
  });
  req.on('timeout', () => { said('no answer within 4 seconds', true); req.destroy(); });
  req.on('error', () => said('no answer, the connection broke off', true));
  req.end(a.body || undefined);
});

/** Waits until the program listens, then visits it. [] when it never does. */
async function visits(port, plan, gone) {
  for (let i = 0; i < 40 && !gone(); i++) {
    if (await new Promise((ok) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); ok(true); }); s.on('error', () => ok(false)); })) {
      const out = [];
      let id = null;
      for (const a of plan.asks) {
        if (gone()) break;
        if (a.withId && id === null) continue; // no id to use yet
        const r = await visit(port, { ...a, url: a.withId ? `${a.url}${id}` : a.url, named: plan.named, withId: a.withId });
        out.push(r);
        if (a.method !== 'POST' || r.status < 200 || r.status > 299) continue;
        let made = null;
        try { made = JSON.parse(r.got); } catch { /* not JSON */ }
        if (made && typeof made === 'object' && (made.id !== undefined || made._id !== undefined)) id = made.id !== undefined ? made.id : made._id;
        // what was added must show in the list it was added to
        const list = plan.asks.find((g) => g.method === 'GET' && g.url === a.url);
        const sent = (() => { try { return Object.values(JSON.parse(a.body)).find((v) => typeof v === 'string'); } catch { return ''; } })();
        if (list && sent && !gone()) {
          const again = await visit(port, { ...list, named: plan.named });
          out.push(again.status === 200 && !again.got.includes(sent) ? { ...again, text: `${again.text} (the "${sent}" that was just added is not in it)`, bad: true } : again);
        }
      }
      // broken JSON is what real clients send now and then: the program must answer it, not fall over
      const post = plan.named && plan.asks.find((a) => a.method === 'POST' && a.body);
      if (post && !gone()) {
        const r = await visit(port, { ...post, body: '{"text": ', named: plan.named });
        out.push(r.status >= 400 && r.status < 500 ? r : { ...r, text: `${r.text} (broken JSON must get an answer like 400, the program must not fall over: wrap JSON.parse in try/catch)`, bad: true });
      }
      return out.map(({ text, bad }) => ({ text, bad }));
    }
    await new Promise((ok) => setTimeout(ok, 200));
  }
  return [];
}

/** How a trial start went, in words, or '' when the program failed. It gets no input, so stopping at the first question is fine. */
function started(r) {
  if (!r || r.skipped || r.stopped) return '';
  if (r.visits) return r.visits.some((v) => v.bad) ? '' : 'it answered every request';
  if (r.timedOut) return 'it was still running, so Glazecode closed it';
  if (r.code === 0) return 'it ran to the end';
  if (/EOFError: EOF when reading a line|ERR_USE_AFTER_CLOSE|readline was closed/.test(r.out)) return 'it started and asked for input';
  return langs.usage(r.out) ? 'it started and explained how to use it' : '';
}

/**
 * The commands the user wrote as examples ("node app.js add milk" adds one), in their order: the best test there is, because
 * it says what was meant. Only plain program starts, nothing with placeholders or a shell trick in it.
 */
function examples(text, list, { recheck = false } = {}) {
  const out = [];
  for (const m of String(text || '').matchAll(/["'`“„]((?:node|python3?|py|php|ruby|lua|bun|deno run|go run|cargo run)\s+[^"'`”“\n]{1,160})["'`”“]/g)) {
    const cmd = m[1].trim();
    const words = cmd.split(/\s+/);
    const file = words.find((w) => /\.\w+$/.test(w));
    if (/[<>|&;$%^\\]|\.\.|…/.test(cmd) || (file && !(list || []).includes(file.replace(/^\.\//, ''))) || out.includes(cmd)) continue;
    out.push(cmd);
  }
  // a program without any words after it is what the trial start does already
  if (!out.some((c) => c.split(/\s+/).length > 2)) return [];
  const tried = out.slice(0, 6);
  // "done 1" with no list after it: show the list once more, to see that something changed
  const verb = (c) => (c.replace(/^(?:node|python3?|py|php|ruby|lua|bun|deno run|go run|cargo run)\s+\S+\s*/, '').split(/\s+/)[0] || '');
  const look = tried.find((c) => LIST.test(verb(c)));
  const lastChange = tried.map(verb).map((v) => CHANGE.test(v)).lastIndexOf(true);
  if (recheck && look && lastChange >= 0 && !tried.slice(lastChange + 1).some((c) => LIST.test(verb(c)))) tried.push(look);
  return tried;
}

const FIRST = { node: 'const [command, ...words] = process.argv.slice(2);', bun: 'const [command, ...words] = process.argv.slice(2);', python: 'command, *words = sys.argv[1:]', python3: 'command, *words = sys.argv[1:]', py: 'command, *words = sys.argv[1:]', ruby: 'command, *words = ARGV', php: '$command = $argv[1] ?? ""; $words = array_slice($argv, 2);' };
/** Said along with a request that shows how the program is called: models like to write one that asks for input instead. */
function callNote(text) {
  const named = [...new Set((String(text || '').match(/[\w./-]+\.(?:[cm]?js|ts|py|rb|php|lua)\b/g) || []).map((f) => f.replace(/^\.\//, '')))];
  const list = examples(text, named);
  const how = list.length ? FIRST[list[0].split(/\s+/)[0]] : '';
  return how ? `\n\n(The program is called like this: ${list.join('; ')}. Each call is a new start that does its one job and ends, so the words come from the command line: ${how} Never ask for input, and keep in a file what the next call has to know.)` : '';
}

/** A copy of the project to try examples in, so that their data doesn't end up in the real one. '' when it is too big. */
function copyOf(root, list) {
  let size = 0;
  for (const f of list) { try { size += fs.statSync(path.join(root, f)).size; } catch { /* gone */ } }
  if (list.length >= 2000 || size > 30e6) return '';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glazecode-try-'));
  for (const f of list) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    try { fs.copyFileSync(path.join(root, f), path.join(dir, f)); } catch { /* gone */ }
  }
  // installed packages are only linked: copying them takes too long
  for (const d of ['node_modules', 'vendor']) if (fs.existsSync(path.join(root, d))) { try { fs.symlinkSync(path.join(root, d), path.join(dir, d), 'junction'); } catch { /* then without */ } }
  return dir;
}
/** Removes the copy; a linked folder is unlinked first, so the real one is never touched. */
function dropCopy(dir) {
  if (!dir || !path.basename(dir).startsWith('glazecode-try-')) return;
  for (const d of ['node_modules', 'vendor']) { const p = path.join(dir, d); try { if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p); } catch { /* not there */ } }
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* the system clears its temporary folder */ }
}

const REFUSED = /^\W*(?:usage:|(?:error: )?(?:invalid|unknown|unrecogni[sz]ed|unsupported) (?:command|option|argument|action)\b)/im;
/** What went wrong with the examples, one line each; only what is certain. */
const LIST = /^(?:list|ls|show|all|print|view)$/i;
const CHANGE = /^(?:done|check|tick|complete|finish|remove|rm|delete|del|toggle|undo|clear)$/i;

function exampleFaults(results) {
  // different commands that all end at the same question: the program waits for typed input and never looked at its arguments
  const ran = results.filter((r) => !r.skipped && r.code === 0);
  const said = new Set(ran.map((r) => String(r.out || '').trim()));
  if (ran.length > 1 && said.size === 1 && /[:?>]$/.test([...said][0])) {
    return [`All ${ran.length} commands printed only "${[...said][0].slice(-80)}" and did nothing. The program asks for typed input, but the words come right behind its name on the command line. Take them from the arguments (process.argv.slice(2) in Node, sys.argv[1:] in Python) and remove the part that asks.`];
  }
  // what an earlier example added ("add buy milk") must show in a later list
  const added = [];
  const shown = [];
  let lastList = null;
  let changedBy = '';
  for (const r of results.filter((x) => !x.skipped && x.code === 0)) {
    const [, verb = '', ...rest] = r.cmd.replace(/^(?:node|python3?|py|ruby|php|deno run|bun)\s+\S+\s*/, '_ ').split(/\s+/);
    const text = rest.join(' ').replace(/^['"]|['"]$/g, '');
    if (CHANGE.test(verb)) changedBy = r.cmd;
    if (LIST.test(verb)) {
      if (changedBy && lastList !== null && String(r.out || '').trim() === lastList) shown.push(`${r.cmd}: shows exactly the same as before "${changedBy}", so that command changed nothing. Its change must be saved and the list must show it (for example "[x]" or "done" next to a finished one).`);
      lastList = String(r.out || '').trim();
      changedBy = '';
    }
    if (/^(?:add|new|create|put|push|save|insert)$/i.test(verb) && /[a-z]{3}/i.test(text)) added.push(text);
    else if (LIST.test(verb) && added.length) {
      const missing = added.filter((a) => !String(r.out || '').toLowerCase().includes(a.toLowerCase()));
      if (missing.length) shown.push(`${r.cmd}: does not show "${missing.join('", "')}", which an earlier command added. What is added must be saved (in a file, since each command is a new start) and shown by the list.`);
    }
  }
  // an error with a stack trace is an error, also when the program still ends with exit code 0
  const trace = (o) => /^\s+at .+[(:]\d+/m.test(o) || /^\w*Error: /m.test(o);
  return [...shown, ...results.filter((r) => !r.skipped).map((r) => (r.timedOut ? `${r.cmd}: did not end by itself. A command gets everything from its arguments, does its job and ends; it must not wait for input.`
    : r.code !== 0 ? `${r.cmd}: failed with exit code ${r.code}.`
      : REFUSED.test(String(r.out || '').slice(0, 600)) ? `${r.cmd}: the program refuses this command, but it is one the user wants. The first argument is the command and everything after it belongs to it${/^node\b/.test(r.cmd) ? ': const [command, ...rest] = process.argv.slice(2);' : '.'}`
      : !String(r.out || '').trim() ? `${r.cmd}: printed nothing at all. Does the program read its arguments (process.argv in Node, sys.argv in Python)? It must not wait for typed input.`
        : trace(String(r.out || '')) ? `${r.cmd}: printed an error: ${String(r.out).split('\n').find((l) => /Error/.test(l)).trim().slice(0, 160)}. A file that does not exist yet at the first start is normal: start with an empty list then, without an error.` : '')).filter(Boolean)];
}

/** Did one of these finished commands already do the job of `proof`? */
const covers = (results, proof) => (results || []).some((r) => r.code === 0 && !r.skipped && (r.cmd === proof.cmd || (proof.cmd === 'npm test' && /^npm (run )?test\b/.test(r.cmd))));

module.exports = { callNote, server, freePort, visits, examples, copyOf, dropCopy, exampleFaults, command, program, started, covers };
