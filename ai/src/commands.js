// Commands the AI asks to run: tests, installing a package, git, a build script.
// The model puts them in a ```run block. Nothing runs until the user clicks Run on it in the chat
// (or the command starts with one the user listed in glazecode.agent.allowedCommands), and the output goes back to the model.
const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const RULE = [
  'You can run commands in the project folder: put them in a ```run block, one command per line (for example the tests, installing a package, git, a build or lint script).',
  'Above each command, write one comment line starting with # that says in plain words what it does and why, for example: # Install pytest into the project so the tests can run',
  'The user sees each command and approves or skips it; then you get what it printed and the exit code, and go on from there.',
  'Only commands this task needs, never several ways of doing the same thing, and nothing that changes files outside the project. Don\'t also tell the user to run them.',
  'Python commands run inside the project\'s own .venv, so pip install puts packages there; add them to requirements.txt too.',
].join('\n');

const MAX_CMDS = 8;
const KEEP = 12000;

/**
 * The commands in the answer's ```run blocks, in order and without repeats, each with the comment written above it
 * (what it does and why), or Glazecode's own description of the command when there is none.
 */
// lines Glazecode itself writes about a command that ran, and the usual first words of a program's output
const OUTPUT = /^(?:Exit code -?\d+\.?|Output:|It printed nothing\.?|(?:up to date|added \d+ packages?|found \d+ vulnerabilit|audited \d+|npm (?:ERR!|error|warn)|Running |Server (?:is )?running|Listening on|Traceback|> \S+@\d))/i;

function parse(md) {
  const text = String(md || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  const out = [];
  for (const m of text.matchAll(/^[ \t]*```run[ \t]*([^\n`]*)\r?\n([\s\S]*?)^[ \t]*```/gm)) {
    // "```run npm test": the command stands right behind the word
    m[1] = m[1].trim() ? `${m[1].trim()}\n${m[2]}` : m[2];
    let joined = '';
    let why = '';
    let skipping = false;
    // a block with one command often has its explanation as the line of text right above it
    const lines = m[1].split(/\r?\n/).filter((l) => l.trim());
    const above = text.slice(0, m.index).replace(/\s+$/, '').split('\n').pop() || '';
    const lead = lines.length === 1 && !/```/.test(above) && above.trim().length > 6 && above.trim().length < 160
      ? above.trim().replace(/^[#>*\-\d.\s]+/, '').replace(/\*\*|__|`/g, '').replace(/:$/, '').trim() : '';
    if (lead) why = lead;
    for (const raw of m[1].split(/\r?\n/)) {
      const line = raw.replace(/\s+$/, '');
      const note = !joined && line.match(/^\s*(?:#|\/\/|rem\s)\s*(.*)$/i);
      if (note) { why = why ? `${why} ${note[1]}` : note[1]; continue; }
      if (!joined && !line.trim()) continue;
      // a line ending in \ (or ^ in cmd, ` in PowerShell) goes on with the next one
      if (/[\\^`]$/.test(line)) { joined += `${line.slice(0, -1).trimEnd()} `; continue; }
      const cmd = (joined + line.trimStart()).trim().replace(/^(\$|>|PS>|PS [A-Z]:\\[^>]*>)\s+/, '');
      joined = '';
      // what an earlier command printed, copied into the block: nothing to run, and everything after it is output too
      if (OUTPUT.test(cmd)) { skipping = true; continue; }
      if (skipping && !/^\s*(\$|>)\s+/.test(line)) continue;
      skipping = false;
      if (cmd && !out.some((o) => o.cmd === cmd)) out.push({ cmd, why: why.trim() || describe(cmd), own: !!why.trim() });
      why = '';
    }
  }
  return out.slice(0, MAX_CMDS);
}

const list = (s) => s.trim().split(/\s+/).filter((w) => !w.startsWith('-')).join(', ');
// Plain words for common commands, for when the model didn't say what one does
const KNOWN = [
  [/^(?:(?:py(?: -3)?|python3?) -m )?pytest\b/, () => 'Runs the Python tests'],
  [/^(?:py(?: -3)?|python3?) -m unittest\b/, () => 'Runs the Python tests'],
  [/^(?:(?:py(?: -3)?|python3?) -m )?pip3? install -r (\S+)/, (m) => `Installs the Python packages listed in ${m[1]} into this project's .venv`],
  [/^(?:(?:py(?: -3)?|python3?) -m )?pip3? install (.+)/, (m) => `Downloads ${list(m[1])} from PyPI and installs it into this project's .venv`],
  [/^(?:py(?: -3)?|python3?) -m venv\b/, () => 'Makes a separate Python environment for this project'],
  [/^(?:py(?: -3)?|python3?) (?:-u )?(\S+\.py)\b/, (m) => `Runs the Python script ${m[1]}`],
  [/^(?:ruff|flake8|pylint|mypy|eslint|tsc --noEmit)\b/, () => 'Checks the code for problems; changes nothing'],
  [/^(?:black|prettier|ruff format|cargo fmt|gofmt|go fmt|dotnet format)\b/, () => 'Reformats the code'],
  [/^npm (?:ci|install|i)\s*$/, () => 'Downloads the packages listed in package.json from npm'],
  [/^npm (?:install|i|add) (.+)/, (m) => `Downloads ${list(m[1])} from npm and adds it to package.json`],
  [/^npm (?:test|t)\b|^npm run test\b/, () => 'Runs the tests'],
  [/^npm run (\S+)/, (m) => `Runs the "${m[1]}" script from package.json`],
  [/^node (\S+)/, (m) => `Runs ${m[1]} with Node.js`],
  [/^cargo test\b/, () => 'Builds and runs the Rust tests'],
  [/^cargo (?:build|check)\b/, () => 'Compiles the Rust code to find errors'],
  [/^cargo run\b/, () => 'Builds and starts the program'],
  [/^cargo add (.+)/, (m) => `Adds the crate ${list(m[1])} to Cargo.toml`],
  [/^cargo clippy\b/, () => 'Checks the Rust code for common mistakes; changes nothing'],
  [/^go test\b/, () => 'Runs the Go tests'],
  [/^go (?:build|vet)\b/, () => 'Compiles the Go code to find errors'],
  [/^go run\b/, () => 'Builds and starts the program'],
  [/^go mod tidy\b/, () => 'Adds missing Go modules to go.mod and removes unused ones'],
  [/^go get (.+)/, (m) => `Downloads the Go module ${list(m[1])}`],
  [/^dotnet test\b/, () => 'Runs the .NET tests'],
  [/^dotnet build\b/, () => 'Compiles the C# project to find errors'],
  [/^dotnet run\b/, () => 'Builds and starts the program'],
  [/^dotnet add .*package (\S+)/, (m) => `Adds the NuGet package ${m[1]} to the project`],
  [/^(?:\.\/)?(?:mvnw?|gradlew?)(?:\.bat)? .*\btest\b/, () => 'Runs the Java tests'],
  [/^(?:\.\/)?(?:mvnw?|gradlew?)(?:\.bat)? /, () => 'Builds the Java project'],
  [/^git status\b/, () => 'Shows which files changed; changes nothing'],
  [/^git diff\b/, () => 'Shows the changes line by line; changes nothing'],
  [/^git log\b/, () => 'Shows the recent commits; changes nothing'],
  [/^git add\b/, () => 'Marks the changed files for the next commit'],
  [/^git commit\b/, () => 'Saves a commit in this project\'s history'],
  [/^git push\b/, () => 'Uploads your commits to the online repository'],
  [/^git pull\b/, () => 'Downloads changes from the online repository and merges them'],
  [/^git (?:checkout|switch) (?:-[bc] )?(\S+)/, (m) => `Switches to the branch ${m[1]}`],
  [/^git init\b/, () => 'Makes this folder a git repository'],
  [/^git (?:reset|restore|checkout --)\b/, () => 'Throws away changes in your files'],
  [/^(?:ls|dir|Get-ChildItem)\b/, () => 'Lists files; changes nothing'],
  [/^(?:cat|type|Get-Content)\b/, () => 'Prints a file; changes nothing'],
  [/^(?:mkdir|md|New-Item)\b/, () => 'Makes a folder'],
  [/^(?:rm|del|rmdir|rd|Remove-Item)\b/, () => 'Deletes files'],
  [/^(?:mv|move|ren|rename|Move-Item)\b/, () => 'Moves or renames files'],
  [/^(?:make|cmake)\b/, () => 'Builds the project'],
];

// Modules that come with Python: small models often try to pip install them, and on PyPI some of those names are other packages
const PY_STDLIB = new Set('abc argparse array ast asyncio base64 bisect calendar collections concurrent contextlib copy csv ctypes dataclasses datetime decimal difflib doctest email enum fractions functools getpass glob gzip hashlib heapq hmac html http imaplib importlib inspect io ipaddress itertools json logging math mimetypes multiprocessing operator os pathlib pickle platform pprint queue random re sched secrets select shelve shlex shutil signal smtplib socket sqlite3 ssl statistics string struct subprocess sys tarfile tempfile textwrap threading time timeit tkinter tomllib traceback turtle types typing unittest urllib uuid venv warnings weakref xml zipfile zoneinfo'.split(' '));

/** Why a command makes no sense and is skipped without asking, or '' when it's fine. */
function pointless(cmd) {
  const m = String(cmd).match(/^(?:(?:py(?: -3)?|python3?) -m )?pip3? install ((?:[\w.-]+\s*)+)$/);
  if (!m) return '';
  const names = m[1].trim().split(/\s+/).filter((n) => !n.startsWith('-'));
  if (!names.length || !names.every((n) => PY_STDLIB.has(n.toLowerCase()))) return '';
  return `${names.join(', ')} ${names.length === 1 ? 'comes' : 'come'} with Python, so there is nothing to install`;
}

/**
 * Every command starts in the project folder and on its own, so a `cd` line does nothing for the ones after it: it is
 * put in front of them, or left out when it only names the project itself or a folder that isn't there.
 */
/** The script a command runs, when that file is not there (an invented `node index.js` in a project without one), or ''. */
function missingScript(cmd, root) {
  const m = String(cmd).match(/^(?:cd\s+("[^"]+"|\S+)\s*&&\s*)?(?:node|nodemon|python3?|py(?: -3)?|ruby|php|deno run|bun|ts-node|tsx)\s+(?:-\S+\s+)*([\w@./\\-]+\.(?:[cm]?[jt]s|py|rb|php))(?=\s|$)/i);
  if (!m) return '';
  const file = path.resolve(root, (m[1] || '').replace(/"/g, ''), m[2]);
  return fs.existsSync(file) ? '' : m[2];
}

function inFolder(list, root) {
  const out = [];
  let sub = '';
  for (const c of list) {
    const m = c.cmd.match(/^cd\s+(?:\/d\s+)?("[^"]+"|\S+)$/i);
    if (!m) { out.push(sub ? { ...c, cmd: `cd ${sub} && ${c.cmd}` } : c); continue; }
    const to = path.resolve(root, sub.replace(/"/g, ''), m[1].replace(/"/g, ''));
    const rel = path.relative(root, to);
    const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(to);
    sub = inside ? (/\s/.test(rel) ? `"${rel}"` : rel) : '';
  }
  return out;
}

/** What a command does, in plain words, or '' when Glazecode doesn't know it. */
function describe(cmd) {
  for (const [re, say] of KNOWN) { const m = String(cmd).match(re); if (m) return say(m); }
  return '';
}

// Commands that can lose work or reach far beyond the project. They are marked in the chat and never run without a click.
const RISKY = [
  /\brm\s+(-\w*[rf]\w*\s+)+(\/|~|\*|\.\.?(\s|$)|[a-z]:)/i,
  /\b(rmdir|rd)\s+\/s\b/i,
  /\bdel\s+(\/\w\s+)*\/s\b/i,
  /\bRemove-Item\b[^|;]*-Recurse/i,
  /\bformat(\.com)?\s+[a-z]:/i,
  /\b(mkfs|diskpart|dd\s+if=)/i,
  /\bgit\s+(push\b[^|;]*(\s-f\b|--force)|reset\s+--hard|clean\s+-\w*f)/i,
  /\b(curl|wget|iwr|Invoke-WebRequest|irm|Invoke-RestMethod)\b[^|]*\|\s*(sh|bash|iex|Invoke-Expression|python)/i,
  /\b(shutdown|reboot|halt)\b/i,
  /\bsudo\b/,
  /\bchmod\s+(-R\s+)?777\s+\//,
  /\breg\s+(add|delete)\b/i,
  /\bnpm\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b/i,
  // these change the whole PC, not just the project: a small model that mixes up its tools installs the wrong thing for good
  /\b(npm|pnpm|bun)\b(?!\s+(ls|list|root|prefix|bin|outdated|view)\b)[^|;&]*\s(-g|--global|--location[=\s]global)(\s|$)/i,
  /\byarn\s+global\s+(add|remove|upgrade)\b/i,
  /\b(npm|yarn|pnpm)\s+(cache\s+clean|store\s+prune|config\s+(set|delete))\b/i,
  /\b(choco|winget|scoop|brew|apt|apt-get|dnf|pacman)\s+(-\S+\s+)*(install|uninstall|remove|upgrade|-S\w*|-R\w*)(\s|$)/i,
  /\bgit\s+config\b[^|;&]*\s--(global|system)\b|\bsetx\s/i,
];
const risky = (cmd) => RISKY.some((re) => re.test(cmd));

/** True when the user allowed this command to run without asking: it starts with one of their entries, word for word. */
function allowed(cmd, list) {
  if (risky(cmd) || /[;&|`]|\$\(/.test(cmd)) return false;
  return (Array.isArray(list) ? list : []).some((a) => {
    const p = String(a || '').trim();
    return p && (cmd === p || cmd.startsWith(`${p} `));
  });
}

const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r(?!\n)/g, '\n');

/** Keep the start and the end of long output: errors and summaries are usually there. */
function trim(out, keep = KEEP) {
  if (out.length <= keep) return out;
  const head = Math.floor(keep * 0.3);
  return `${out.slice(0, head)}\n… (${out.length - keep} characters left out) …\n${out.slice(-(keep - head))}`;
}

/**
 * Runs one command in the project folder, in the system shell, and resolves with what it printed.
 * onData gets the output as it comes; stop() ends it. Never takes input: a command that waits for it gets end-of-file.
 */
function start(cmd, cwd, { env = {}, onData = () => {}, timeoutMs = 10 * 60 * 1000 } = {}) {
  let out = '';
  let child;
  let timedOut = false;
  let stopped = false;
  const begun = Date.now();
  const done = new Promise((resolve) => {
    try {
      child = cp.spawn(cmd, { cwd, shell: true, windowsHide: true, env: { ...process.env, ...env, FORCE_COLOR: '0', NO_COLOR: '1', PYTHONUNBUFFERED: '1', CI: process.env.CI || '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ cmd, code: -1, out: String(e.message || e), ms: 0 });
      return;
    }
    const take = (b) => {
      const s = plain(b.toString('utf8'));
      out += s;
      if (out.length > KEEP * 4) out = out.slice(0, KEEP) + out.slice(-KEEP * 2);
      onData(s);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => { timedOut = true; kill(child); }, timeoutMs);
    child.on('error', (e) => { out += `\n${e.message}`; });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ cmd, code: code == null ? -1 : code, out: trim(out.trim()), ms: Date.now() - begun, timedOut, stopped });
    });
  });
  return { done, stop: () => { stopped = true; kill(child); } };
}

function kill(child) {
  if (!child || child.exitCode != null) return;
  // shell: true puts the real program under a shell; on Windows only taskkill /t reaches it
  if (process.platform === 'win32') cp.spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }).on('error', () => {});
  else child.kill('SIGTERM');
}

/** One line per command for the chat, after it ran. */
function summary(r) {
  if (r.skipped) return `skipped ${r.cmd}`;
  const why = r.timedOut ? 'stopped after the time limit' : r.stopped ? 'stopped' : r.code === 0 ? 'ok' : `exit code ${r.code}`;
  return `ran ${r.cmd} (${why})`;
}

/** What the model gets back: each command, how it ended and what it printed. */
function report(results) {
  const parts = results.map((r) => {
    if (r.skipped) return `$ ${r.cmd}\n${r.why ? `Glazecode skipped this command: ${r.why}.` : 'The user skipped this command.'}`;
    const end = r.timedOut ? 'It was stopped after the time limit.' : r.stopped ? 'The user stopped it.' : `Exit code ${r.code}.`;
    return `$ ${r.cmd}\n${end}\n${r.out ? `Output:\n${r.out}` : 'It printed nothing.'}`;
  });
  return `${parts.join('\n\n')}\n\nThat is what the commands did. Go on with the task: fix what failed, or say briefly that it's done. Run more commands the same way only if they are needed.`;
}

module.exports = { missingScript, RULE, inFolder, pointless, describe, parse, risky, allowed, start, summary, report, trim, MAX_CMDS };
