// The Run button: runs the program Glazecode built in a terminal tab of its own. What it prints shows there and
// what you type goes to it. The steps its language needs first (installing packages, compiling) run in the same tab.
// Only ever runs when you press Run, never on its own.
'use strict';
const vscode = require('vscode');
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { show, stopProcess } = require('./langs');

const WIN = process.platform === 'win32';
const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}\/?[^\s'")\]]*/;
const tabs = new Map(); // root -> { term, write, proc, line, stopped, closed, again }

function tab(root) {
  const old = tabs.get(root);
  if (old && !old.closed) return old;
  const emitter = new vscode.EventEmitter();
  let ready;
  const opened = new Promise((r) => (ready = r));
  const t = { proc: null, line: '', stopped: false, closed: false };
  const pty = {
    onDidWrite: emitter.event,
    open: () => ready(),
    close: () => { t.closed = true; t.stopped = true; stopProcess(t.proc); tabs.delete(root); },
    handleInput: (d) => type(t, d),
  };
  t.term = vscode.window.createTerminal({ name: `Run: ${path.basename(root)}`, pty, iconPath: new vscode.ThemeIcon('play') });
  t.write = (s) => { const x = s.replace(/\r?\n/g, '\r\n'); opened.then(() => emitter.fire(x)); };
  tabs.set(root, t);
  return t;
}

// The program reads whole lines, so what you type is shown here and sent on Enter.
function type(t, d) {
  if (d === '\x03') { if (t.proc) { t.stopped = true; t.write('^C\n'); stopProcess(t.proc); } return; }
  if (!t.proc && t.again && !t.busy) return typeArgs(t, d);
  if (!t.proc || !t.proc.stdin || !t.proc.stdin.writable) return;
  if (d === '\x04') { t.proc.stdin.end(); return; }
  for (const ch of d) {
    if (ch === '\r' || ch === '\n') { t.write('\n'); t.proc.stdin.write(`${t.line}\n`); t.line = ''; }
    else if (ch === '\x7f' || ch === '\b') { if (t.line) { t.line = t.line.slice(0, -1); t.write('\b \b'); } }
    else if (ch >= ' ') { t.line += ch; t.write(ch); }
  }
}

// After the program ends, a line typed in the tab runs it again with that line as its arguments.
function typeArgs(t, d) {
  for (const ch of d) {
    if (ch === '\r' || ch === '\n') {
      t.write('\n');
      const line = t.line.trim();
      t.line = '';
      if (line) rerun(t, words(line));
    } else if (ch === '\x7f' || ch === '\b') { if (t.line) { t.line = t.line.slice(0, -1); t.write('\b \b'); } }
    else if (ch >= ' ') { t.line += ch; t.write(ch); }
  }
}

/** A typed line as arguments: spaces split them, quotes keep them together. */
function words(line) {
  const out = [];
  for (const m of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** The program's command with extra arguments; cargo run, dotnet run and npm start need -- before them. */
function withArgs(cmd, args) {
  if (!args.length) return cmd;
  const tool = path.basename(cmd[0]).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
  const sep = /^(cargo|dotnet|npm)$/.test(tool) && !cmd.includes('--') ? ['--'] : [];
  return [...cmd, ...sep, ...args];
}

async function rerun(t, args) {
  const a = t.again;
  t.busy = true;
  t.stopped = false;
  const out = { text: '', url: null };
  const cmd = withArgs(a.cmd, args);
  t.write(`\x1b[38;2;165;133;242m> ${show(cmd.map((x) => (path.isAbsolute(x) && x.startsWith(a.root) ? path.relative(a.root, x) : x)))}\x1b[0m\n`);
  const code = await step(t, cmd, a.root, a.env, a.onUrl, out);
  t.busy = false;
  const res = t.stopped ? { code, output: out.text, stopped: true } : { code, output: out.text, last: !!code, args };
  t.write(ending(res));
  if (a.onRerun) a.onRerun(res);
}

function ending(res) {
  if (res.stopped) return '\x1b[33mStopped.\x1b[0m\n';
  return `${res.code ? `\x1b[31mThe program stopped with exit code ${res.code}.\x1b[0m` : '\x1b[32mThe program finished.\x1b[0m'}\n\x1b[2mType arguments and press Enter to run it again with them (for example: add "buy milk").\x1b[0m\n`;
}

function step(t, cmd, root, env, onUrl, out) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (code) => { if (!done) { done = true; t.proc = null; resolve(code); } };
    let p;
    try {
      p = cp.spawn(cmd[0], cmd.slice(1), { cwd: root, shell: WIN && /^(npm|npx)$/.test(cmd[0]), windowsHide: true, env: { ...process.env, ...env } });
    } catch (e) { t.write(`${e.message}\n`); return finish(127); }
    t.proc = p;
    t.line = '';
    const on = (d) => {
      const s = d.toString();
      out.text += s;
      if (out.text.length > 200000) out.text = out.text.slice(-100000);
      t.write(s);
      const u = onUrl && !out.url && s.match(URL_RE);
      if (u) { out.url = u[0].replace('0.0.0.0', '127.0.0.1'); onUrl(out.url); }
    };
    p.stdout.on('data', on);
    p.stderr.on('data', on);
    p.on('error', (e) => { t.write(`${/ENOENT/.test(e.message) ? `${cmd[0]} was not found.` : e.message}\n`); finish(127); });
    p.on('close', (code) => finish(code === null ? 1 : code));
  });
}

/**
 * Run the steps in the project's Run tab, the last one being the program.
 * Resolves when the program ends: { code, output, failedStep, last, stopped }.
 */
async function run(root, steps, { env = {}, onUrl, onRerun } = {}) {
  const t = tab(root);
  t.again = null;
  t.line = '';
  if (t.proc) { t.stopped = true; stopProcess(t.proc); await new Promise((r) => setTimeout(r, 400)); }
  t.stopped = false;
  t.term.show(true);
  const out = { text: '', url: null };
  const cmds = steps.filter((s) => Array.isArray(s));
  for (const s of steps) {
    if (s.done) { try { s.done(); } catch { /* only a note for next time */ } continue; }
    if (s.mkdir) { fs.mkdirSync(path.join(root, s.mkdir), { recursive: true }); continue; }
    const last = s === cmds[cmds.length - 1];
    t.write(`\x1b[38;2;165;133;242m> ${show(s.map((a) => (path.isAbsolute(a) && a.startsWith(root) ? path.relative(root, a) : a)))}\x1b[0m\n`);
    const code = await step(t, s, root, env, onUrl, out);
    if (t.stopped) { t.write('\x1b[33mStopped.\x1b[0m\n'); return { code, output: out.text, stopped: true }; }
    if (code !== 0 && !last) {
      t.write(`\x1b[31mThis step stopped with exit code ${code}.\x1b[0m\n`);
      return { code, output: out.text, failedStep: s, last };
    }
    if (last) {
      t.again = { cmd: s, root, env, onUrl, onRerun };
      t.write(ending({ code }));
      return code ? { code, output: out.text, failedStep: s, last } : { code: 0, output: out.text };
    }
  }
  t.write('\x1b[32mThe program finished.\x1b[0m\n');
  return { code: 0, output: out.text };
}

function register(context) {
  context.subscriptions.push({ dispose: () => { for (const t of tabs.values()) stopProcess(t.proc); tabs.clear(); } });
}

module.exports = { run, register, URL_RE, words, withArgs };
