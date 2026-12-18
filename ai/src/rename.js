// "Rename price to priceOf everywhere" is no work for an AI: the code itself says where a name is used. This does it exactly,
// in every file at once, for JavaScript and TypeScript. Whenever a use is not completely clear it does nothing at all,
// and the AI gets the request as usual.
'use strict';
const fs = require('fs');
const path = require('path');
const calls = require('./calls');

const JS = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const ENDS = ['', '.js', '.ts', '.tsx', '.jsx', '.mjs', '.cjs', '/index.js', '/index.ts'];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (n) => new RegExp(`(?<![\\w$])${esc(n)}(?![\\w$])`, 'g');

/** What the request wants renamed: { names: [{ from, to }], files: [{ from, to }], more: is there anything else in it }, or null. */
function parse(text) {
  let t = String(text || '');
  if (!/\brename\b/i.test(t) || t.length > 600) return null;
  const list = { names: [], files: [] };
  t = t.replace(/(?:(?:the\s+)?file\s+)?[`"']?([\w./-]+\.[a-z]{1,4})[`"']?\s+(?:to|into|->)\s+[`"']?([\w./-]+\.[a-z]{1,4})[`"']?(?![\w/])/gi, (all, from, to) => { list.files.push({ from, to }); return ' '; });
  t = t.replace(/\brename\s+(?:the\s+)?(?:(?:function|method|class|constant|variable)\s+)?[`"']?([A-Za-z_$][\w$]*)(?:\(\))?[`"']?\s+(?:to|into|->)\s+[`"']?([A-Za-z_$][\w$]*)(?:\(\))?[`"']?/gi, (all, from, to) => { list.names.push({ from, to }); return ' '; });
  if (!list.names.length && !list.files.length) return null;
  const rest = t.replace(/\b(?:every ?thing|all|it|that|the tests?|tests?)\s+(?:has to|have to|must|should|needs? to)\s+(?:still |keep |go on )?(?:work|working|pass|run)\w*(?:\s+(?:like|as)\s+before)?/gi, ' ')
    .replace(/\b(?:rename|everywhere|also|and|then|please|pls|the|file|files|function|in|whole|entire|all|project|code|too|across|throughout|it|is|used|imports?|update|references?|usages?|of|to)\b|[^\p{L}]/giu, ' ');
  return { ...list, more: /\p{L}/u.test(rest) };
}

/** The code with the same length, but with spaces instead of texts and comments, so that only real names are left. */
function bare(code) {
  const out = code.split('');
  const wipe = (a, b) => { for (let i = a; i < b && i < out.length; i++) if (out[i] !== '\n') out[i] = ' '; };
  const depth = []; // open ${ } in template texts
  let i = 0;
  const template = (from) => {
    let k = from;
    while (k < code.length) {
      if (code[k] === '\\') { k += 2; continue; }
      if (code[k] === '`') { wipe(from, k); return k + 1; }
      if (code[k] === '$' && code[k + 1] === '{') { wipe(from, k); depth.push(0); return k + 2; }
      k++;
    }
    wipe(from, k);
    return k;
  };
  while (i < code.length) {
    const c = code[i];
    if (c === '/' && code[i + 1] === '/') { const e = code.indexOf('\n', i); const to = e < 0 ? code.length : e; wipe(i, to); i = to; continue; }
    if (c === '/' && code[i + 1] === '*') { const e = code.indexOf('*/', i + 2); const to = e < 0 ? code.length : e + 2; wipe(i, to); i = to; continue; }
    if (c === '"' || c === "'") { let k = i + 1; while (k < code.length && code[k] !== c && code[k] !== '\n') k += code[k] === '\\' ? 2 : 1; wipe(i + 1, k); i = k + 1; continue; }
    if (c === '`') { i = template(i + 1); continue; }
    if (c === '/' && /(?:^|[=(,:!&|?{};[\n+\-*%~^<>]|\breturn|\btypeof|=>)\s*$/.test(out.slice(Math.max(0, i - 20), i).join(''))) {
      let k = i + 1;
      let set = false;
      while (k < code.length && code[k] !== '\n' && (set || code[k] !== '/')) { if (code[k] === '\\') k++; else if (code[k] === '[') set = true; else if (code[k] === ']') set = false; k++; }
      if (code[k] === '/') { wipe(i + 1, k); i = k + 1; continue; }
    }
    if (depth.length && c === '{') depth[depth.length - 1]++;
    if (depth.length && c === '}') { if (depth[depth.length - 1] === 0) { depth.pop(); i = template(i + 1); continue; } depth[depth.length - 1]--; }
    i++;
  }
  return out.join('');
}

/** The file of the project that `to` means when `rel` loads it, or ''. */
function target(rel, to, have) {
  if (!/^\.{1,2}\//.test(to)) return '';
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(rel), to));
  return ENDS.map((e) => base + e).find((f) => have.has(f)) || ['.ts', '.tsx'].map((e) => base.replace(/\.jsx?$/, e)).find((f) => have.has(f)) || '';
}
const LOADS = /(\brequire\s*\(\s*|\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\n]+)\2/g;

/** New texts for one name, or null when one use of it isn't clear. `code`: rel -> text. */
function name({ from, to }, code) {
  const g = new Map([...code].map(([rel, t]) => [rel, bare(t)]));
  const have = new Set(code.keys());
  for (const t of g.values()) if (word(to).test(t)) return null; // the new name is taken
  const def = new RegExp(`(?:\\bfunction\\s*\\*?\\s*|\\bclass\\s+|\\b(?:const|let|var)\\s+)${esc(from)}(?![\\w$])`, 'g');
  let at = [...g].filter(([, t]) => (t.match(def) || []).length);
  // several files have a thing of that name: the one that gives it to others by this name is meant, the rest are left alone
  const gives = new RegExp(`(?:module\\.)?exports\\.${esc(from)}(?![\\w$])|module\\.exports\\s*=\\s*\\{[^{}]*(?<![\\w$.])${esc(from)}(?![\\w$])|\\bexport\\s+(?:default\\s+)?(?:async\\s+)?(?:function\\s*\\*?|class|const|let|var)\\s*${esc(from)}(?![\\w$])|\\bexport\\s*\\{[^{}]*(?<![\\w$.])${esc(from)}(?![\\w$])`);
  if (at.length > 1) at = at.filter(([, t]) => gives.test(t));
  // exactly one file defines it, once, at the outermost level
  if (at.length !== 1 || at[0][1].match(def).length !== 1 || !new RegExp(`^(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?${def.source}`, 'm').test(at[0][1])) return null;
  const home = at[0][0];
  const next = new Map();
  for (const [rel, text] of code) {
    const t = g.get(rel);
    const spots = [...t.matchAll(word(from))].map((m) => m.index);
    if (!spots.length) {
      // passes everything of that file on, so others may get the name from here
      if (rel !== home && /\bexport\s*\*|\.\.\.\s*require\s*\(/.test(t) && [...text.matchAll(LOADS)].some((m) => target(rel, m[3], have) === home)) return null;
      continue;
    }
    const loads = [...text.matchAll(LOADS)].filter((m) => t.slice(m.index, m.index + m[1].length).trim() && target(rel, m[3], have) === home);
    if (rel !== home && !loads.length) continue; // another thing with the same name
    const braces = []; // where names are taken from the file, or given to others
    const spaces = new Set(); // names for the whole file: const prices = require('./prices')
    for (const m of loads) {
      const before = t.slice(0, m.index);
      const b = before.match(/\{([^{}]*)\}\s*=?\s*$/);
      const all = before.match(/(?:\b(?:const|let|var)\s+([\w$]+)\s*=\s*|\*\s*as\s+([\w$]+)\s*)$/);
      const direct = text.slice(m.index + m[0].length).match(/^\s*\)\s*\.\s*([\w$]+)/);
      if (b) braces.push([before.length - b[0].length, before.length]);
      else if (all) spaces.add(all[1] || all[2]);
      else if (!direct) return null;
    }
    if (rel === home) for (const m of t.matchAll(/(?:module\.exports\s*=\s*|\bexport\s*)\{([^{}]*)\}/g)) braces.push([m.index, m.index + m[0].length]);
    const taken = rel === home || braces.some(([a, b]) => spots.some((s) => s >= a && s < b));
    const change = [];
    for (const s of spots) {
      const left = t.slice(0, s).trimEnd();
      const right = t.slice(s + from.length).trimStart();
      const inBraces = braces.some(([a, b]) => s >= a && s < b);
      if (inBraces) {
        // module.exports = { price: other } gives away something else under this name
        if (/^:/.test(right) && rel === home) return null;
        if (/\bas$|:$/.test(left)) { if (rel !== home || !/:$/.test(left)) return null; }
        // { price as x } and { price: x } keep x, so nothing else in the file changes
        change.push(s);
        continue;
      }
      if (/\.$/.test(left) && !/\.\.\.$/.test(left)) {
        const owner = (left.match(/([\w$.]+)\s*\??\.$/) || [])[1] || '';
        if (spaces.has(owner) || (rel === home && /^(?:module\.)?exports$/.test(owner))) change.push(s);
        else if (/\)\s*\.$/.test(left) && loads.some((m) => s > m.index && s - m.index < m[0].length + 12)) change.push(s);
        continue; // item.price is something else
      }
      if (/^:(?!:)/.test(right) && /[{,]$/.test(left)) continue; // a key in some object
      if (!taken) continue;
      const declares = /\b(?:const|let|var|function|class|\*)$/.test(left);
      if (declares && !(rel === home && s === [...t.matchAll(def)][0].index + [...t.matchAll(def)][0][0].length - from.length)) return null;
      // a parameter or a short { price } somewhere: it could be another price
      if (/^[,}]/.test(right) && /[{,]$/.test(left) && /\{[^{}()]*$/.test(left)) return null;
      const closing = /[(,]$/.test(left) ? t.slice(s).match(/^[\w$\s,={}[\]:.?]*\)\s*(=>|\{)/) : null;
      if (closing || /^=>/.test(right)) return null;
      change.push(s);
    }
    if (!change.length) continue;
    let out = text;
    for (const s of change.sort((a, b) => b - a)) out = out.slice(0, s) + to + out.slice(s + from.length);
    next.set(rel, out);
  }
  return next.has(home) ? next : null;
}

/** New texts and the move for one file, or null. `all`: every file of the project. */
function file({ from, to }, code, all) {
  const found = all.filter((f) => f === from || (!from.includes('/') && path.posix.basename(f) === from));
  if (found.length !== 1 || !JS.test(from) || path.extname(from) !== path.extname(to)) return null;
  const old = found[0];
  const now = to.includes('/') ? path.posix.normalize(to) : path.posix.join(path.posix.dirname(old), to);
  if (path.posix.dirname(now) !== path.posix.dirname(old) || all.includes(now)) return null; // in another folder its own imports would change too
  const stem = (f) => path.posix.basename(f).replace(/\.\w+$/, '');
  const have = new Set(code.keys());
  const next = new Map();
  for (const [rel, text] of code) {
    const out = text.replace(LOADS, (whole, how, q, what) => (target(rel, what, have) === old ? `${how}${q}${what.replace(new RegExp(`${esc(stem(old))}(\\.\\w+)?$`), (x, end) => stem(now) + (end || ''))}${q}` : whole));
    if (out !== text) next.set(rel, out);
  }
  return { next, old, now };
}

/**
 * Works out the whole change without touching anything: { write: Map of rel -> text, moves: [{ from, to }], said }, or null
 * when only a person or the AI can decide it.
 */
function plan(root, list, text) {
  const want = parse(text);
  if (!want) return null;
  const read = (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return null; } };
  let code = new Map(list.filter((f) => JS.test(f)).map((f) => [f, read(f)]).filter(([, t]) => t !== null && t.length < 1e6));
  const first = new Map(code);
  const moves = [];
  let all = [...list];
  for (const n of want.names) {
    const next = n.from === n.to ? null : name(n, code);
    if (!next) return null;
    for (const [rel, t] of next) code.set(rel, t);
  }
  for (const f of want.files) {
    const r = file(f, code, all);
    if (!r) return null;
    // a page or a setting that names the file: that is for someone who understands it
    for (const other of list.filter((x) => /\.(?:html?|json|ya?ml|toml|vue|svelte)$/i.test(x) && !/package-lock/.test(x))) if ((read(other) || '').includes(path.posix.basename(r.old))) return null;
    for (const [rel, t] of r.next) code.set(rel, t);
    code = new Map([...code].map(([rel, t]) => [rel === r.old ? r.now : rel, t]));
    all = all.map((x) => (x === r.old ? r.now : x));
    moves.push({ from: r.old, to: r.now });
  }
  const was = (rel) => moves.reduceRight((n, m) => (n === m.to ? m.from : n), rel);
  const write = new Map([...code].filter(([rel, t]) => first.get(was(rel)) !== t));
  const said = [...want.names.map((n) => `${n.from} to ${n.to}`), ...moves.map((m) => `${m.from} to ${m.to}`)].join(' and ');
  return { write, moves, said, more: want.more };
}

/** Is everything that is loaded still there after it? */
const fits = (root, list, touched) => !calls.broken(root, list, touched).length;

module.exports = { parse, bare, plan, fits };
