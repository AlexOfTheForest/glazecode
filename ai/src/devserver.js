// Runs npm projects the AI creates (e.g. Vite + React): `npm install`, then `npm run dev`,
// in a visible terminal tab so you can see every line. Glazecode only ever runs these two
// commands here, never commands the model makes up. Turn off with glazecode.agent.autoRun.
const vscode = require('vscode');
const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const servers = new Map(); // root -> { proc, url, term, write, ready: Promise<string> }
let npmVersion; // undefined = not checked, null = missing, string = version

/** npm version, or null when Node.js/npm isn't installed. Cached; re-checked while missing. */
function npmAvailable() {
  if (npmVersion) return npmVersion;
  try {
    const r = cp.spawnSync('npm', ['-v'], { shell: true, encoding: 'utf8', timeout: 15000, windowsHide: true });
    npmVersion = r.status === 0 && /^\d+\./.test((r.stdout || '').trim()) ? r.stdout.trim() : null;
  } catch { npmVersion = null; }
  return npmVersion;
}

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function record(s, text) {
  for (const line of stripAnsi(text).split(/\r?\n/)) if (line.trim()) s.log.push({ t: Date.now(), line });
  if (s.log.length > 400) s.log.splice(0, s.log.length - 400);
}

/** Last n output lines of a project's terminal. */
function tail(root, n = 30) {
  const s = servers.get(root);
  return s ? s.log.slice(-n).map((l) => l.line).join('\n') : '';
}

const ERR = /\b(error|failed to|cannot find|could not|unexpected token|is not defined|does not provide an export|is not exported)\b/i;
/** Error output (with a few lines of context) printed since a point in time. */
function errorsSince(root, since) {
  const s = servers.get(root);
  if (!s) return [];
  const lines = s.log.filter((l) => l.t >= since);
  const out = [];
  for (let i = 0; i < lines.length && out.length < 8; i++) {
    if (ERR.test(lines[i].line)) { out.push(lines.slice(i, i + 6).map((l) => l.line).join('\n')); i += 5; }
  }
  return out;
}

function readPkg(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { return null; }
}
const isNpmProject = (root) => !!(root && readPkg(root));
const hasDevScript = (root) => { const p = readPkg(root); return !!(p && p.scripts && p.scripts.dev); };

/**
 * A React project the model wrote without package.json (it often forgets it): the files it needs to run,
 * or null. Without them the preview serves raw JSX and the browser stops at the first "<".
 */
function missingReactFiles(root) {
  if (!root || readPkg(root)) return null;
  const read = (rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return ''; } };
  const html = read('index.html');
  const entry = (html.match(/<script[^>]*type=["']module["'][^>]*src=["']\/?([^"']+\.[jt]sx)["']/i) || [])[1]
    || ['src/main.jsx', 'src/main.tsx', 'src/index.jsx'].find((p) => fs.existsSync(path.join(root, p)));
  if (!entry) return null;
  const code = [];
  const walk = (dir, depth) => {
    let list = [];
    try { list = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory() && depth < 4) walk(rel, depth + 1);
      else if (/\.([jt]sx?|css)$/.test(e.name)) code.push(read(rel));
    }
  };
  walk('src', 0);
  code.push(read('vite.config.js'));
  const all = code.join('\n');
  const uses = (name) => new RegExp(`from\\s+['"]${name.replace('/', '\\/')}['"/]|@import\\s+["']${name}["']`).test(all);
  const deps = { react: '^18.3.1', 'react-dom': '^18.3.1' };
  for (const [name, v] of [['lucide-react', '^1.91.0'], ['react-router-dom', '^6.28.0'], ['framer-motion', '^11.11.0']]) if (uses(name)) deps[name] = v;
  const dev = { vite: '^5.4.0', '@vitejs/plugin-react': '^4.3.0' };
  const tailwind = uses('tailwindcss') || uses('@tailwindcss/vite');
  if (tailwind) Object.assign(dev, { tailwindcss: '^4.3.5', '@tailwindcss/vite': '^4.3.5' });
  const out = {
    'package.json': `${JSON.stringify({ name: path.basename(root).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'site', private: true, version: '0.0.0', type: 'module', scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' }, dependencies: deps, devDependencies: dev }, null, 2)}\n`,
  };
  if (!fs.existsSync(path.join(root, 'vite.config.js')) && !fs.existsSync(path.join(root, 'vite.config.ts'))) {
    out['vite.config.js'] = tailwind
      ? "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nimport tailwindcss from '@tailwindcss/vite';\n\nexport default defineConfig({ plugins: [react(), tailwindcss()] });\n"
      : "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\n\nexport default defineConfig({ plugins: [react()] });\n";
  }
  return out;
}

/** A terminal tab whose output we write ourselves. */
function makeTerminal(root) {
  const emitter = new vscode.EventEmitter();
  let open;
  const opened = new Promise((r) => (open = r));
  const buffer = [];
  const pty = {
    onDidWrite: emitter.event,
    open: () => { for (const b of buffer) emitter.fire(b); buffer.length = 0; open(); },
    close: () => stop(root),
    handleInput: (d) => { if (d === '\x03') stop(root); }, // Ctrl+C stops the server
  };
  const term = vscode.window.createTerminal({ name: `Glazecode: ${path.basename(root)}`, pty, iconPath: new vscode.ThemeIcon('server-process') });
  const write = (s) => { const t = s.replace(/\r?\n/g, '\r\n'); opened.then(() => emitter.fire(t)); };
  return { term, write };
}

function run(cmd, root, write) {
  return new Promise((resolve) => {
    write(`\x1b[38;2;165;133;242m> ${cmd}\x1b[0m\n`);
    const p = cp.spawn(cmd, { cwd: root, shell: true, windowsHide: true, env: { ...process.env, FORCE_COLOR: '1' } });
    p.stdout.on('data', (d) => write(d.toString()));
    p.stderr.on('data', (d) => write(d.toString()));
    p.on('close', (code) => resolve(code));
    p.on('error', (e) => { write(`${e.message}\n`); resolve(1); });
  });
}

/**
 * Make sure the project's dev server is running and return its URL.
 * Runs `npm install` first when node_modules is missing or package.json changed.
 */
async function ensure(root, { install = false } = {}) {
  let s = servers.get(root);
  const needInstall = install || !fs.existsSync(path.join(root, 'node_modules'));
  if (s && s.proc && s.url && !needInstall) return s.url;
  if (!s) {
    const { term, write } = makeTerminal(root);
    s = { term, proc: null, url: null, log: [] };
    s.write = (t) => { record(s, t); write(t); };
    servers.set(root, s);
    term.show(true);
  }
  const prev = s.ready;
  s.ready = (async () => {
    if (prev) await prev.catch(() => {});
    if (needInstall) {
      const code = await run('npm install', root, s.write);
      if (code !== 0) throw new Error(`npm install failed:\n${tail(root, 25)}`);
    }
    if (s.proc && s.url) return s.url; // already running: Vite picks up new packages itself
    if (!hasDevScript(root)) throw new Error('package.json has no "dev" script.');
    return new Promise((resolve, reject) => {
      s.write('\x1b[38;2;165;133;242m> npm run dev\x1b[0m\n');
      const p = cp.spawn('npm run dev', { cwd: root, shell: true, windowsHide: true, env: { ...process.env, FORCE_COLOR: '1', BROWSER: 'none' } });
      s.proc = p;
      let out = '';
      const onData = (d) => {
        const t = d.toString();
        s.write(t);
        out = (out + stripAnsi(t)).slice(-4000);
        const m = out.match(/(https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+\/?[^\s]*)/);
        if (m && !s.url) { s.url = m[1].replace('[::1]', 'localhost'); resolve(s.url); }
      };
      p.stdout.on('data', onData);
      p.stderr.on('data', onData);
      p.on('close', (code) => {
        s.write(`\n[dev server stopped${code ? ` (exit ${code})` : ''}]\n`);
        s.proc = null; s.url = null;
        reject(new Error('The dev server stopped. See the terminal tab for details.'));
      });
      setTimeout(() => { if (!s.url) reject(new Error('The dev server did not report a URL within 90 seconds.')); }, 90000);
    });
  })();
  return s.ready;
}

function kill(proc) {
  if (!proc || proc.exitCode !== null) return;
  if (process.platform === 'win32') cp.spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
  else proc.kill('SIGTERM');
}

function stop(root) {
  const s = servers.get(root);
  if (!s) return;
  servers.delete(root);
  kill(s.proc);
  s.term.dispose();
}

function register(context) {
  context.subscriptions.push({ dispose: () => { for (const s of servers.values()) kill(s.proc); servers.clear(); } });
}

module.exports = { missingReactFiles, tail, errorsSince, register, ensure, stop, npmAvailable, isNpmProject, hasDevScript, readPkg, stripAnsi };
