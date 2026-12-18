// Which function calls which, worked out from the code itself. A model sees a few files at a time; this tells it where a
// function or a text on the screen is made, who uses it, and after a change whether a caller was left behind.
'use strict';
const fs = require('fs');
const path = require('path');

const CODE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|cs|kt|swift|php|rb|dart|lua)$/i;
const JS = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const NOT_A_NAME = new Set('if for while switch catch return function async await typeof new super constructor with do else try in of delete void yield def class import export require print println printf len range str int list dict set'.split(' '));
const DEFINED = [
  /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([\w$]+)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[\w$]+\s*=>)/,
  /^\s*(?:module\.)?exports\.([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/,
  /^\s*(?:pub(?:\([^)]*\))?\s+|public\s+|private\s+|static\s+|async\s+|override\s+|suspend\s+)*(?:def|fn|fun|func)\s+(?:\([^)]*\)\s*)?([\w$]+)/,
  /^\s+(?:public\s+|private\s+|protected\s+|internal\s+|static\s+|async\s+|override\s+|virtual\s+|final\s+)+[\w<>[\],.?]+\s+([\w$]+)\s*\([^;]*$/,
  /^\s+(?:static\s+|async\s+|get\s+|set\s+|\*\s*)*([\w$]+)\s*\([^()]*\)\s*\{/,
];
const defined = (line) => { for (const re of DEFINED) { const m = line.match(re); if (m && !NOT_A_NAME.has(m[1])) return m[1]; } return ''; };
const indent = (l) => (l.match(/^\s*/) || [''])[0].length;
const bare = (l) => l.replace(/(["'])(?:\\.|(?!\1)[^\\])*\1/g, '""').replace(/(^|[^:])\/\/.*$|^\s*(?:\*|#(?!\[)).*$/, '$1');

/** { defs: name -> [{ rel, line, text }], calls: name -> [{ rel, line, from }] } for the code files in `list`. */
function graph(root, list) {
  const defs = new Map();
  const files = [];
  for (const rel of list.filter((f) => CODE.test(f)).slice(0, 800)) {
    let code = '';
    try { if (fs.statSync(path.join(root, rel)).size < 400000) code = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { continue; }
    const lines = code.split(/\r?\n/);
    const own = [];
    lines.forEach((l, i) => {
      const name = l.length < 400 ? defined(l) : '';
      if (!name) return;
      own.push({ name, line: i + 1, indent: indent(l) });
      if (!defs.has(name)) defs.set(name, []);
      defs.get(name).push({ rel, line: i + 1, text: l.trim().replace(/\s*\{?\s*$/, '').slice(0, 110) });
    });
    files.push({ rel, lines, own });
  }
  const calls = new Map();
  for (const { rel, lines, own } of files) {
    const inside = (i) => { const d = indent(lines[i]); for (let k = own.length - 1; k >= 0; k--) if (own[k].line - 1 === i || (own[k].line - 1 < i && own[k].indent < d)) return own[k].name; return ''; };
    lines.forEach((l, i) => {
      if (l.length > 2000) return;
      const here = defined(l);
      for (const m of bare(l).matchAll(/(?<![\w$])([\w$]{2,})\s*\(/g)) {
        if (!defs.has(m[1]) || (m[1] === here && m.index <= l.indexOf(here) + 1)) continue;
        if (!calls.has(m[1])) calls.set(m[1], []);
        calls.get(m[1]).push({ rel, line: i + 1, from: inside(i) });
      }
    });
  }
  return { defs, calls, files, inside: (rel, line) => { const f = files.find((x) => x.rel === rel); if (!f) return ''; const at = f.own.filter((o) => o.line <= line && (o.line === line || o.indent < indent(f.lines[line - 1]))).pop(); return at ? at.name : ''; } };
}

/** Texts the request quotes from the screen, without the parts a program fills in: "72 h ago" -> " h ago". */
function quoted(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/"([^"\n]{3,80})"|“([^”\n]{3,80})”|(?<![\p{L}\d])'([^'\n]{3,80})'(?![\p{L}])/gu)) {
    const part = (m[1] || m[2] || m[3]).split(/\d+(?:[.,:]\d+)*/).sort((a, b) => b.length - a.length)[0];
    if (part.trim().length >= 3 && /\p{L}{2}/u.test(part)) out.push(part);
  }
  return out.slice(0, 4);
}

/** What the request is about, as the code has it: where a quoted text is made, the functions it names, and who calls them. */
function about(root, list, request, room = 1800) {
  const ask = String(request || '');
  const texts = quoted(ask);
  const words = new Set(ask.match(/[A-Za-z_$][\w$]{2,}/g) || []);
  if (!texts.length && ![...words].some((w) => /[a-z][A-Z]|_/.test(w) || ask.includes(`${w}(`)) && !/\b(?:function|method|funktion|funkci\w*)\b/i.test(ask)) return '';
  const g = graph(root, list);
  const names = [];
  const out = [];
  for (const t of texts) {
    let at = [];
    for (const f of g.files) f.lines.forEach((l, i) => { if (at.length < 40 && l.length < 1000 && l.includes(t)) at.push({ rel: f.rel, line: i + 1, text: l.trim().slice(0, 140) }); });
    // tests repeat the texts of the program
    const real = at.filter((a) => !/(^|\/)(?:tests?|specs?|__tests__|e2e|build|scripts)\/|[._-](?:test|spec)s?\.\w+$|(^|\/)test[._-]/i.test(a.rel));
    if (real.length) at = real;
    if (!at.length || at.length > 4) continue;
    out.push(`The text "${t.trim()}" is made here:\n${at.map((a) => `- ${a.rel}:${a.line}: ${a.text}`).join('\n')}`);
    for (const a of at) { const n = g.inside(a.rel, a.line); if (n) names.push(n); }
  }
  for (const w of words) if (g.defs.has(w) && (/[a-z][A-Z]|_/.test(w) || ask.includes(`${w}(`) || new RegExp(`\\b(?:function|method)\\s+${w.replace(/\$/g, '\\$')}\\b`, 'i').test(ask))) names.push(w);
  for (const n of [...new Set(names)].slice(0, 5)) {
    const d = g.defs.get(n) || [];
    if (!d.length || d.length > 3) continue;
    const used = (g.calls.get(n) || []).map((c) => `${c.rel}:${c.line}${c.from && c.from !== n ? ` in ${c.from}` : ''}`);
    out.push(`${n} is in ${d.map((x) => `${x.rel}:${x.line}`).join(' and ')}. ${used.length ? `Called from: ${[...new Set(used)].slice(0, 12).join(', ')}${used.length > 12 ? ` and ${used.length - 12} more` : ''}` : 'Nothing in the project calls it directly'}.`);
  }
  return out.join('\n').slice(0, room);
}

// ---------- after a change: does everything that is imported still exist? ----------
/** The names a JavaScript file gives to others, or null when that can't be said for sure. */
function given(code) {
  const t = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const out = new Set();
  if (/export\s*\*|module\.exports\s*=\s*(?![\s{])|Object\.assign\(\s*(?:module\.)?exports|(?:module\.)?exports\[/.test(t)) return null;
  for (const m of t.matchAll(/module\.exports\s*=\s*\{([\s\S]*?)\}\s*(?:;|$|\n)/g)) {
    if (/\.\.\.|[({]/.test(m[1])) return null;
    for (const p of m[1].split(',')) { const n = p.trim().match(/^['"]?([\w$]+)/); if (n) out.add(n[1]); }
  }
  for (const m of t.matchAll(/(?:module\.)?exports\.([\w$]+)\s*=/g)) out.add(m[1]);
  for (const m of t.matchAll(/export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\s*\*?|class|const|let|var|type|interface|enum|namespace)\s+([\w$]+)/g)) out.add(m[1]);
  for (const m of t.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)) for (const p of m[1].split(',')) { const n = p.trim().match(/([\w$]+)\s*$/); if (n) out.add(n[1]); }
  if (/export\s+(?:const|let|var)\s*[{[]/.test(t)) return null;
  return out;
}

/** Imports between the project's own files that lead nowhere since `touched` changed: ["src/cart.js:1 …"]. */
function broken(root, list, touched) {
  const have = new Set(list);
  const hot = new Set([...touched].map((f) => f.replace(/\\/g, '/')));
  const out = [];
  const read = (rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return ''; } };
  for (const rel of list.filter((f) => /\.html?$/i.test(f) && hot.has(f))) {
    read(rel).split(/\r?\n/).forEach((l, i) => {
      for (const m of l.matchAll(/<script\b[^>]*\ssrc=["']([^"'{}<>$]+)["']|<link\b(?=[^>]*stylesheet)[^>]*\shref=["']([^"'{}<>$]+)["']/gi)) {
        const to = (m[1] || m[2]).split(/[?#]/)[0];
        if (!to || /^(?:[a-z][\w+.-]*:|\/)/i.test(to) || fs.existsSync(path.join(root, path.posix.dirname(rel), decodeURI(to)))) continue;
        out.push(`${rel}:${i + 1} loads "${to}", but there is no such file, so this part of the page does nothing. Put its code into ${rel} itself (${m[1] ? 'in a <script> at the end of the body' : 'in a <style>'}), or write ${to}.`);
      }
    });
  }
  for (const rel of list.filter((f) => JS.test(f)).slice(0, 800)) {
    const lines = read(rel).split(/\r?\n/);
    lines.forEach((l, i) => {
      const m = l.match(/^\s*(?:const|let|var)\s+\{([^}]*)\}\s*=\s*require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)\s*;?\s*$/) || l.match(/^\s*import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/);
      const only = m ? null : l.match(/^\s*(?:(?:const|let|var)\s+[\w$]+\s*=\s*)?require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/) || l.match(/^\s*import\s+(?:[^'"]+\s+from\s*)?['"](\.{1,2}\/[^'"]+)['"]/);
      const to = m ? m[2] : only && only[1];
      if (!to || /[?]|\b(?:dist|build|generated|out)\//.test(to)) return;
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(rel), to));
      if (base.startsWith('..')) return;
      const target = ['', '.js', '.ts', '.tsx', '.jsx', '.mjs', '.cjs', '.json', '/index.js', '/index.ts', '/index.tsx', '/index.jsx'].map((e) => base + e).find((f) => have.has(f))
        || (/\.js$/.test(base) ? [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')].find((f) => have.has(f)) : '');
      if (!target) {
        if (!hot.has(rel) || fs.existsSync(path.join(root, base))) return;
        const same = list.filter((f) => path.posix.basename(f).replace(/\.\w+$/, '') === path.posix.basename(base).replace(/\.\w+$/, ''));
        out.push(`${rel}:${i + 1} loads "${to}", but there is no such file.${same.length === 1 ? ` There is ${same[0]}.` : ''}`);
        return;
      }
      if (!m || !JS.test(target) || !(hot.has(rel) || hot.has(target))) return;
      const names = given(read(target));
      if (!names) return;
      const gone = m[1].split(',').map((p) => p.trim().replace(/^type\s+/, '').split(/\s+as\s+|\s*[:=]\s*/)[0].trim()).filter((n) => /^[\w$]+$/.test(n) && n !== 'default' && !names.has(n));
      if (gone.length) out.push(`${rel}:${i + 1} takes ${gone.join(', ')} from ${target}, but that file only gives: ${[...names].join(', ') || 'nothing'}. Change the side that is wrong.`);
    });
  }
  return out.slice(0, 8);
}

/**
 * Two slips that make a test fail while the code looks right: a parameter with the name of an imported function (the
 * function can't be reached any more), and a function that never uses what it is given. Only told when something failed.
 */
function slips(root, touched, output = '') {
  const out = [];
  // req.body is something Express fills in; a plain node:http server has to read the body itself
  for (const rel of [...touched].filter((f) => /\.(?:[cm]?js|ts)$/i.test(f))) {
    let code = '';
    try { code = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { continue; }
    if (/\breq(?:uest)?\.body\b/.test(code) && /require\(\s*['"](?:node:)?https?['"]\s*\)|from\s+['"](?:node:)?https?['"]/.test(code) && !/express|koa|fastify|body-?parser|\.body\s*=/.test(code)) {
      out.push(`${rel} uses req.body, but plain node:http never fills it: read the body with req.on('data') and req.on('end'), then JSON.parse it.`);
    }
    if (/\breq(?:uest)?\.(?:params|query)\b/.test(code) && /require\(\s*['"](?:node:)?https?['"]\s*\)|from\s+['"](?:node:)?https?['"]/.test(code) && !/express|koa|fastify|\.(?:params|query)\s*=/.test(code)) {
      out.push(`${rel} uses req.params or req.query, which plain node:http never fills: take the id from the address, for example const id = Number(req.url.split('/')[2]).`);
    }
  }
  if (/\[object Object\]/.test(output)) out.push('"[object Object]" in the output: a whole object was joined to a text or added to a number. Take the field out of it that is meant, or call the function that gives the value.');
  else if (/\bNaN\b/.test(output)) out.push('"NaN" in the output: something that is no number was used in a calculation. Often an object or undefined was passed where a number belongs.');
  for (const rel of [...touched].filter((f) => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(f)).slice(0, 20)) {
    let code = '';
    try { code = fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r/g, ''); } catch { continue; }
    const taken = new Set([...code.matchAll(/^\s*(?:const|let|var|import)\s+\{([^}]*)\}\s*(?:=\s*require\(|from\s)/gm)].flatMap((m) => m[1].split(',').map((p) => p.trim().split(/\s+as\s+|\s*:\s*/).pop().trim())));
    // strings and comments left out: './fee' is no use of fee
    const plain = code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, (m, q) => (q ? '""' : ''));
    for (const name of taken) {
      if (/^[\w$]+$/.test(name) && (plain.match(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])(?!\\s*:)`, 'g')) || []).length === 1) out.push(`${rel} takes "${name}" from another file but never uses it. Is a call to it missing?`);
    }
    // const winner = winner(board) can never run: the new name hides the function it calls
    for (const m of plain.matchAll(/\b(?:const|let)\s+([\w$]+)\s*=\s*(?:await\s+)?([\w$]+)\s*\(/g)) {
      if (m[1] === m[2]) out.push(`${rel}:${plain.slice(0, m.index).split('\n').length}: "const ${m[1]} = ${m[1]}(…)" always fails, because the new ${m[1]} hides the function ${m[1]}. Give the variable another name, for example result.`);
    }
    // a function from another file added or counted without being called: the sum becomes text
    for (const m of code.matchAll(/^\s*(?:const|let|var)\s+\{([^}]*)\}\s*=\s*require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/gm)) {
      let other = '';
      for (const ext of ['', '.js', '.cjs', '/index.js']) { try { other = fs.readFileSync(path.join(root, path.dirname(rel), m[2] + ext), 'utf8'); break; } catch { /* next */ } }
      for (const name of m[1].split(',').map((p) => p.trim().split(/\s*:\s*/).pop().trim()).filter((p) => /^[\w$]+$/.test(p))) {
        if (new RegExp(`(?:function\\s*[\\w$]*\\s*)?\\([^()]*(?<![\\w$])${name}(?![\\w$])[^()]*\\)\\s*(?:=>|\\{)`).test(plain)) continue; // a parameter hides it
        if (!new RegExp(`function\\s+${name}\\s*\\(|${name}\\s*=\\s*(?:async\\s*)?(?:function|\\([^)]*\\)\\s*=>|[\\w$]+\\s*=>)`).test(other)) continue;
        if (new RegExp(`[-+*/]\\s*${name}(?![\\w$(.\\s])|[-+*/]\\s*${name}\\s*[;,)\\n}:\\]]|(?<![\\w$.])${name}\\s*[-+*/](?![=/*])`).test(plain)) out.push(`${rel} adds or counts the function ${name} itself, not its result: call it, ${name}(…).`);
      }
    }
    for (const m of code.matchAll(/^([ \t]*)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)\s*\(((?:[^(){}]|\{[^(){}]*\})*)\)\s*\{\n([\s\S]*?)\n\1\}/gm)) {
      const line = code.slice(0, m.index).split('\n').length;
      // plain names, and the names inside { } of a parameter like { delivery = false } = {}
      const params = [...m[3].replace(/\{([^{}]*)\}/g, (all, inner) => `,${inner.split(',').map((x) => x.trim().split(/\s*:\s*/).pop()).join(',')},`).split(',')].map((x) => x.trim().replace(/[?:=\s].*$/, ''));
      for (const p of params.filter((x) => /^[\w$]+$/.test(x))) {
        if (taken.has(p)) out.push(`${rel}:${line}: the parameter "${p}" of ${m[2]} has the same name as the imported function ${p}, so ${p}() can't be called in there. Give the parameter another name.`);
        else if (!p.startsWith('_') && !new RegExp(`(?<![\\w$])${p.replace(/\$/g, '\\$')}(?![\\w$])|\\barguments\\b`).test(m[4])) out.push(`${rel}:${line}: ${m[2]} never uses "${p}", so its result can't depend on it.`);
      }
    }
  }
  return out.slice(0, 6);
}

/** "rename prices.js to catalog.js" and the AI wrote the new file: the old one, when nothing uses it any more. */
function leftOver(root, list, request, written) {
  const t = String(request || '');
  if (!/\b(?:renam|mov|umbenen|premenuj|presu)/i.test(t)) return [];
  const out = [];
  for (const m of t.matchAll(/([\w-]+\.\w{1,5})["'`]?\s*(?:to|into|in|zu|nach|na|->|=>|→)\s*["'`]?([\w-]+\.\w{1,5})(?![\w/])/g)) {
    const olds = list.filter((f) => path.posix.basename(f) === m[1]);
    const now = list.filter((f) => path.posix.basename(f) === m[2] && written.includes(f));
    if (olds.length !== 1 || now.length !== 1 || path.extname(m[1]) !== path.extname(m[2])) continue;
    const name = m[1].replace(/\.\w+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const used = list.filter((f) => f !== olds[0] && CODE.test(f)).some((f) => { try { return new RegExp(`[/"'\`]${name}(?:\\.\\w+)?["'\`]`).test(fs.readFileSync(path.join(root, f), 'utf8')); } catch { return true; } });
    if (!used) out.push(olds[0]);
  }
  return out;
}

module.exports = { leftOver, slips, graph, about, quoted, given, broken };
