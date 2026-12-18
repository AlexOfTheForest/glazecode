// The documentation of the packages a project really uses, in the version that is installed: read from node_modules,
// .venv, Cargo's and Go's own folders on this PC. The model asks with "DOCS name topic", and gets it by itself when an
// error says that something isn't in a package. Nothing goes over the network unless glazecode.docs.online is on.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const log = require('./log');

const read = (f, max = 3e6) => { try { return fs.statSync(f).size > max ? '' : fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const json = (f) => { try { return JSON.parse(read(f)); } catch { return null; } };
const dirs = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const NAME = /^(?:@[\w.-]+\/)?[\w.-]+$/;

// ---------- which packages, in which version ----------
/** The folder with the packages of the project's own .venv, or ''. */
function python(root) {
  const lib = path.join(root, '.venv', 'Lib', 'site-packages');
  if (fs.existsSync(lib)) return lib;
  const l = path.join(root, '.venv', 'lib');
  const v = dirs(l).find((n) => /^python3/.test(n));
  return v ? path.join(l, v, 'site-packages') : '';
}
const norm = (s) => s.toLowerCase().replace(/[-_.]+/g, '-');
const pyInfo = (site) => dirs(site).map((d) => d.match(/^(.+?)-(\d[^-]*)\.dist-info$/)).filter(Boolean).map((m) => ({ name: m[1], version: m[2], info: path.join(site, m[0]) }));
const rustLocks = (root) => [...read(path.join(root, 'Cargo.lock')).matchAll(/\[\[package\]\]\s+name = "([^"]+)"\s+version = "([^"]+)"\s+source/g)].map((m) => ({ name: m[1], version: m[2] }));
const goMods = (root) => [...read(path.join(root, 'go.mod')).matchAll(/^\s*(?:require\s+)?([\w.-]+\.[\w-]+\/\S+)\s+(v\S+)/gm)].map((m) => ({ name: m[1], version: m[2] }));

/** [{ name, version }] of the packages the project itself lists, as installed here. */
function installed(root) {
  if (!root) return [];
  const out = [];
  const pkg = json(path.join(root, 'package.json'));
  for (const name of Object.keys({ ...(pkg && pkg.dependencies), ...(pkg && pkg.devDependencies) })) {
    const p = NAME.test(name) && json(path.join(root, 'node_modules', name, 'package.json'));
    if (p) out.push({ name, version: p.version });
  }
  const site = python(root);
  if (site) {
    const wanted = new Set(read(path.join(root, 'requirements.txt')).split(/\r?\n/).map((l) => norm(l.replace(/#.*/, '').trim().split(/[=<>!~;[\s]/)[0])).filter(Boolean));
    for (const p of pyInfo(site)) if (wanted.has(norm(p.name))) out.push({ name: p.name, version: p.version });
  }
  const listed = new Set([...read(path.join(root, 'Cargo.toml')).matchAll(/^\s*"?([\w-]+)"?\s*=/gm)].map((m) => m[1]));
  for (const p of rustLocks(root)) if (listed.has(p.name)) out.push(p);
  out.push(...goMods(root));
  return out.slice(0, 60);
}

// ---------- reading one package ----------
/** The parts of a README about `topic`: the sections whose heading or text names it, best first. */
function sections(md, topic, room) {
  const text = String(md || '').replace(/\r/g, '').replace(/^\s*(?:\[?!\[|<\/?(?:p|div|a|img|br|h1|picture|source)\b).*$/gim, '').replace(/\n{3,}/g, '\n\n');
  const words = String(topic || '').toLowerCase().match(/[\w$.-]{2,}/g) || [];
  if (!words.length) return text.trim().slice(0, room);
  const score = (p) => {
    const low = p.toLowerCase();
    const head = low.split('\n')[0];
    return words.reduce((n, w) => n + (head.includes(w) ? 10 : 0) + Math.min(5, low.split(w).length - 1), 0);
  };
  let out = '';
  for (const p of text.split(/\n(?=#{1,4} )/).map((x, i) => ({ x, i, s: score(x) })).filter((x) => x.s).sort((a, b) => b.s - a.s || a.i - b.i)) {
    if (out.length >= room) break;
    out += `${p.x.slice(0, room - out.length).trim()}\n\n`;
  }
  return out.trim();
}

// a line that declares something, per kind of package
const START = {
  ts: /^\s*(?:export\s+)?(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|interface|type|const|let|var|enum|namespace)\s+([\w$]+)/,
  py: /^\s*(?:async\s+)?(?:def|class)\s+(\w+)/,
  rs: /^\s*pub\s+(?:async\s+|unsafe\s+|const\s+)*(?:fn|struct|enum|trait|type|const|macro)\s+(\w+)/,
  go: /^(?:func\s+(?:\([^)]*\)\s*)?|type\s+)([A-Z]\w*)/,
};
/** Declarations in source or type files: the whole declaration for names that fit `topic`, and the names of all of them. */
function declarations(files, kind, topic, room) {
  const words = (String(topic || '').match(/[\w$]{2,}/g) || []).map((w) => w.toLowerCase());
  const names = new Set();
  const hits = [];
  for (const f of files) {
    const lines = read(f, 1.5e6).split(/\r?\n/);
    lines.forEach((l, i) => {
      const m = l.match(START[kind]);
      const name = m ? m[1] : words.length && kind === 'ts' ? (l.match(/^\s{2,}(?:readonly\s+)?([\w$]+)\??\s*[(:<]/) || [])[1] : '';
      if (!name || (name.startsWith('_') && !words.includes(name.toLowerCase()))) return;
      if (m && !/^\s{4,}/.test(l)) names.add(name);
      const low = name.toLowerCase();
      const s = words.includes(low) ? (m ? 4 : 3) : words.some((w) => w.length > 3 && low.includes(w)) ? 1 : 0;
      if (s) hits.push({ s, text: whole(lines, i, kind) });
    });
  }
  hits.sort((a, b) => b.s - a.s);
  const seen = new Set();
  let out = '';
  for (const h of hits) {
    if (seen.has(h.text) || out.length + h.text.length > room) continue;
    seen.add(h.text);
    out += `${h.text}\n`;
  }
  return { text: out.trim(), names: [...names] };
}

/** The declaration that starts on line i, with the comment above it (or Python's text below it), at most 25 lines of code. */
function whole(lines, i, kind) {
  let from = i;
  while (from > 0 && i - from < 12 && /^\s*(?:\*|\/\*|\/\/|#|@)/.test(lines[from - 1])) from--;
  let to = i + 1;
  let open = 0;
  for (let k = i; k < Math.min(lines.length, i + 25); k++) {
    open += (lines[k].match(/[({[]/g) || []).length - (lines[k].match(/[)}\]]/g) || []).length;
    to = k + 1;
    if (open <= 0) break;
  }
  if (kind === 'py' && /^\s*[ru]?("""|''')/i.test(lines[to] || '')) {
    const at = to;
    do to++; while (to < lines.length && to - at < 14 && !/("""|''')\s*$/.test(lines[to - 1].slice(to - 1 === at ? lines[at].search(/["']/) + 3 : 0)));
  }
  return lines.slice(from, to).join('\n');
}

/** Files in a package's folder that fit `re`, the outer ones first. */
function walk(dir, re, max = 60, depth = 3) {
  const out = [];
  const go = (d, n) => {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list.sort((a, b) => a.isDirectory() - b.isDirectory())) {
      if (out.length >= max || /^(?:\.|_?tests?$|__pycache__|node_modules)/.test(e.name)) continue;
      if (e.isDirectory()) { if (n < depth) go(path.join(d, e.name), n + 1); } else if (re.test(e.name)) out.push(path.join(d, e.name));
    }
  };
  go(dir, 0);
  return out;
}
function readme(dir) {
  const f = dirs(dir).find((n) => /^readme(\.(md|markdown|rst|txt))?$/i.test(n));
  return f ? read(path.join(dir, f)) : '';
}

/** { version, readme, files, kind } of an installed package, or null. */
function locate(root, name) {
  if (!root || !/^@?[\w.-]+(?:\/[\w.-]+)*$/.test(name) || name.split('/').some((p) => /^\.+$/.test(p))) return null;
  const pkg = json(path.join(root, 'node_modules', name, 'package.json'));
  if (pkg) {
    const dir = path.join(root, 'node_modules', name);
    let types = walk(dir, /\.d\.(?:ts|mts|cts)$/);
    const main = pkg.types || pkg.typings;
    if (main) { const m = path.join(dir, /\.d\./.test(main) ? main : `${main}.d.ts`); types = [m, ...types.filter((f) => f !== m)]; }
    if (!types.length) types = walk(path.join(root, 'node_modules', '@types', name.replace(/^@/, '').replace('/', '__')), /\.d\.ts$/);
    return { version: pkg.version, readme: readme(dir), files: types.length ? types : walk(dir, /\.(?:m|c)?js$/, 20, 2), kind: 'ts' };
  }
  const site = python(root);
  const tops = (p) => read(path.join(p.info, 'top_level.txt')).split(/\s+/).filter(Boolean);
  const py = site && pyInfo(site).find((p) => norm(p.name) === norm(name) || tops(p).includes(name));
  if (py) {
    const meta = read(path.join(py.info, 'METADATA')).replace(/\r/g, '');
    const mods = [...tops(py), py.name, py.name.replace(/-/g, '_').toLowerCase()];
    const top = mods.map((t) => path.join(site, t)).find((d) => fs.existsSync(d));
    const one = mods.map((t) => path.join(site, `${t}.py`)).find((f) => fs.existsSync(f));
    return { version: py.version, readme: meta.slice(meta.indexOf('\n\n') + 2), files: top ? walk(top, /\.pyi?$/) : one ? [one] : [], kind: 'py' };
  }
  const crate = rustLocks(root).find((p) => norm(p.name) === norm(name));
  if (crate) {
    const base = path.join(process.env.CARGO_HOME || path.join(os.homedir(), '.cargo'), 'registry', 'src');
    const d = dirs(base).map((n) => path.join(base, n, `${crate.name}-${crate.version}`)).find((x) => fs.existsSync(x));
    if (d) return { version: crate.version, readme: readme(d), files: walk(path.join(d, 'src'), /\.rs$/), kind: 'rs' };
  }
  const mod = goMods(root).find((p) => p.name === name || p.name.endsWith(`/${name}`));
  if (mod) {
    const d = path.join(process.env.GOMODCACHE || path.join(process.env.GOPATH || path.join(os.homedir(), 'go'), 'pkg', 'mod'), `${mod.name.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`)}@${mod.version}`);
    if (fs.existsSync(d)) return { version: mod.version, readme: readme(d), files: walk(d, /(?<!_test)\.go$/), kind: 'go' };
  }
  return null;
}

/** The answer to "DOCS name topic" from what is installed, or '' when the package isn't here. */
function find(root, name, topic = '', room = 9000) {
  const p = locate(root, name);
  if (!p) return '';
  let d = declarations(p.files, p.kind, topic, room * 0.55);
  if (!topic && d.names.length && d.names.length <= 12) d = declarations(p.files, p.kind, d.names.join(' '), room * 0.55); // a small package: show all of it
  const text = sections(p.readme, topic, Math.max(1500, room * 0.9 - d.text.length));
  const names = d.names.slice(0, 120).join(', ');
  return [
    `${name} ${p.version} (the version installed in this project)${topic ? `, about "${topic}"` : ''}:`,
    d.text && `Declarations:\n\`\`\`\n${d.text}\n\`\`\``,
    text && `From its documentation:\n${text}`,
    topic && !d.text && !text && `Nothing in this version is called "${topic}".`,
    !d.text && names && `It has: ${names}`,
  ].filter(Boolean).join('\n').slice(0, room);
}

/** Errors that say something isn't in a package: what that package really has. */
function forErrors(root, errs, room = 5000) {
  const out = [];
  const first = (p) => (p.startsWith('@') ? p : p.split('.')[0]);
  for (const e of errs || []) {
    const s = String(e);
    let m;
    let pkg = '';
    let what = '';
    if ((m = s.match(/cannot import name '(\w+)' from '([\w.]+)'/))) [, what, pkg] = m;
    else if ((m = s.match(/module '([\w.]+)' has no attribute '(\w+)'/))) [, pkg, what] = m;
    else if ((m = s.match(/["']([@\w][\w./-]*)["'] has no exported member (?:named )?["'](\w+)/))) [, pkg, what] = m;
    else if ((m = s.match(/does not provide an export named ['"]?(\w+)/))) {
      what = m[1];
      const from = s.match(/node_modules\/(?:\.vite\/deps\/)?((?:@[\w.-]+[/_])?[\w-]+)/) || s.match(/module ['"]([@\w][\w./-]*)['"] does not/);
      pkg = from ? from[1] : '';
    }
    const text = pkg && (find(root, pkg, what, room / 2) || find(root, first(pkg), what, room / 2));
    if (text && !out.includes(text)) out.push(text);
  }
  return out.slice(0, 2).join('\n\n');
}

/** What the system prompt says about the packages, or ''. */
function prompt(root, online = false, request = '') {
  const list = installed(root);
  if (!list.length && !online) return '';
  const example = list.length ? `${list[0].name} the function you need` : 'zod object';
  // a package the request names comes with its documentation right away: small models never ask for it
  const words = new Set(String(request).toLowerCase().match(/[@\w][\w./-]*/g) || []);
  const named = list.filter((p) => p.name.length > 2 && words.has(p.name.toLowerCase())).slice(0, 2).map((p) => find(root, p.name, '', 3500)).filter(Boolean).join('\n\n');
  return `\n\n${named ? `${named}\n\n` : ''}${list.length ? `Installed packages, with their exact versions: ${list.map((p) => `${p.name} ${p.version}`).join(', ').slice(0, 1500)}. Use only what these versions have. ` : ''}When you are not sure how a package works, first reply with ONLY a line "DOCS name topic" (for example "DOCS ${example}"): Glazecode answers from its documentation, and then you do the task.`;
}

/** Where the documentation of a package that isn't installed can be had, for glazecode.docs.online. */
function addresses(root, name) {
  if (!NAME.test(name)) return [];
  const npm = { url: `https://registry.npmjs.org/${name.replace('/', '%2F')}`, pick: (j) => ({ version: (j['dist-tags'] || {}).latest, readme: j.readme }) };
  const pypi = { url: `https://pypi.org/pypi/${encodeURIComponent(name)}/json`, pick: (j) => ({ version: (j.info || {}).version, readme: (j.info || {}).description }) };
  const here = dirs(root || '');
  if (name.startsWith('@') || here.includes('package.json')) return [npm];
  return here.includes('requirements.txt') || here.some((f) => f.endsWith('.py')) ? [pypi] : [npm, pypi];
}

const asked = new Map(); // address -> what came back
/** The documentation from npm or PyPI, only called while glazecode.docs.online is on. '' when there is none. */
async function online(root, name, topic, room = 9000) {
  for (const a of addresses(root, name)) {
    if (!asked.has(a.url)) {
      const entry = log.start({ purpose: 'package documentation', method: 'GET', url: a.url, headers: {} });
      try {
        const res = await fetch(a.url, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        asked.set(a.url, a.pick(await res.json()));
        log.finish(entry, { status: res.status });
      } catch (e) { log.finish(entry, { error: e.message }); continue; }
    }
    const d = asked.get(a.url);
    if (d.readme) return `${name} ${d.version} (the newest version; it isn't installed in this project yet):\n${sections(d.readme, topic, room) || sections(d.readme, '', room)}`;
  }
  return '';
}

/** The answers to "DOCS name topic" lines: { text, names }. */
async function lookUp(root, asks, room, useNet) {
  let text = '';
  const names = [];
  for (const a of asks) {
    const [, full, topic = ''] = a.what.match(/^(\S+)\s*([\s\S]*)$/) || [];
    if (!full) continue;
    const name = full.replace(/(.)@[\d^~v].*$/, '$1');
    const part = Math.max(2500, room / asks.length);
    const t = find(root, name, topic, part) || (useNet ? await online(root, name, topic, part) : '');
    text += `${t || `DOCS ${name}: that package isn't installed in this project${useNet ? ' and has no documentation on npm or PyPI' : ''}. Use only what you are sure about, or do without it.`}\n\n`;
    names.push(`${name} docs${t ? '' : ' (not found)'}`);
  }
  return { text: text.trim(), names };
}

module.exports = { lookUp, installed, find, forErrors, prompt, sections, addresses };
