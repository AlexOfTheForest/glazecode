// Small changes to files that are already there: the model writes only the lines that change, not the whole file.
//   ```edit src/app.js
//   <<<<<<< SEARCH
//   the lines as they are now
//   =======
//   the lines as they should be
//   >>>>>>> REPLACE
//   ```
// A change is made only where its SEARCH lines are found exactly once. Otherwise nothing is guessed: the model is
// told what went wrong and shown what the file really says there.
'use strict';

const START = /^\s*<{5,9}\s*(?:SEARCH|ORIGINAL)?\s*$/i;
const MIDDLE = /^\s*={5,9}\s*$/;
const END = /^\s*>{5,9}\s*(?:REPLACE|UPDATED)?\s*$/i;

/** What a code block does to its file: 'edit' (change parts), 'append' (go on with a file that was cut off) or 'write'. */
function kindOf(info, content) {
  const word = String(info || '').trim().split(/[\s:]/)[0].toLowerCase();
  if (word === 'append') return 'append';
  // some models put the markers into a normal ```js path block
  const first = String(content || '').split('\n').find((l) => l.trim());
  return word === 'edit' || (first && START.test(first) && /[A-Z]/i.test(first)) ? 'edit' : 'write';
}

/** Inside an edit, a ``` line belongs to the code until the change is closed. */
function insideHunk(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (END.test(lines[i])) return false;
    if (START.test(lines[i])) return true;
  }
  return false;
}

/** The finished changes in an edit block: [{ search, replace }], each a list of lines. A change that was cut off is left out. */
function hunks(body) {
  const out = [];
  let cur = null;
  for (const line of String(body || '').replace(/\r\n/g, '\n').split('\n')) {
    if (!cur) { if (START.test(line)) cur = { search: [], replace: null }; continue; }
    if (cur.replace === null && MIDDLE.test(line)) { cur.replace = []; continue; }
    if (cur.replace !== null && END.test(line)) { out.push(cur); cur = null; continue; }
    // ">>>>>>> REPLACE" where the ======= belongs: what comes after it is the new text
    if (cur.replace === null && END.test(line)) { cur.replace = []; cur.loose = true; continue; }
    (cur.replace === null ? cur.search : cur.replace).push(line);
  }
  if (cur && cur.loose && cur.replace.some((l) => l.trim())) out.push(cur);
  return out;
}

// READ shows long files with line numbers in front; a model that copies them along means the code
const NUMBERED = /^\s{0,5}\d{1,6} {2}/;
const NUMBERED_1 = /^\s{0,5}\d{1,6} /; // with only one space; then the numbers have to count up
function unnumber(lines) {
  const full = lines.filter((l) => l.trim());
  const all = (re) => full.length && full.every((l) => re.test(l) || /^\s*\d{1,6}$/.test(l));
  const n = full.map((l) => parseInt(l, 10));
  const re = all(NUMBERED) ? NUMBERED : full.length > 1 && all(NUMBERED_1) && n.every((x, i) => !i || x === n[i - 1] + 1) ? NUMBERED_1 : null;
  return re ? lines.map((l) => l.replace(re, '').replace(/^\s*\d{1,6}$/, '')) : lines;
}
const indentOf = (l) => (l.match(/^[ \t]*/) || [''])[0];
const trimEnds = (lines) => {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
};

/** Every place where `want` stands in `have`, comparing lines with `norm`. */
function places(have, want, norm) {
  const w = want.map(norm);
  const at = [];
  for (let i = 0; i + w.length <= have.length; i++) {
    let k = 0;
    while (k < w.length && norm(have[i + k]) === w[k]) k++;
    if (k === w.length) at.push(i);
  }
  return at;
}

/** The part of the file that looks most like `want`, with line numbers, to show the model what is really there. */
function nearest(have, want, around = 4) {
  const set = new Set(want.map((l) => l.trim()).filter((l) => l.length > 3));
  let best = { n: 0, at: 0 };
  for (let i = 0; i < have.length; i++) {
    let n = 0;
    for (let k = 0; k < want.length && i + k < have.length; k++) if (set.has(have[i + k].trim())) n++;
    if (n > best.n) best = { n, at: i };
  }
  if (!best.n) return '';
  const from = Math.max(0, best.at - around);
  return have.slice(from, Math.min(have.length, best.at + want.length + around, from + 80)).map((l, i) => `${String(from + i + 1).padStart(5)}  ${l}`).join('\n');
}

const depth = (ls) => { const t = ls.join('\n').replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1|\/\/.*/g, ''); return (t.match(/[({[]/g) || []).length - (t.match(/[)}\]]/g) || []).length; };
/** The old lines ended by closing their own bracket and the new ones forgot to: the closing line comes back. */
function closeAgain(search, replace) {
  const last = search[search.length - 1] || '';
  const end = trimEnds(replace);
  if (!/^\s*[)}\]]+[;,]?\s*$/.test(last) || !end.length || depth(search) !== 0 || depth(end) !== -depth([last]) || depth(end) < 1) return replace;
  return [...end, last];
}

/** Makes the changes. Returns { text, done, failed: [{ search, why, near }] }; a change that doesn't fit leaves the text alone. */
function apply(text, list) {
  const src = String(text || '');
  const eol = /\r\n/.test(src) ? '\r\n' : '\n';
  let lines = src.replace(/\r\n/g, '\n').split('\n');
  const failed = [];
  let done = 0;
  for (const h of list) {
    let search = trimEnds(unnumber(h.search));
    let replace = search.length === trimEnds(h.search).length && h.search.length ? unnumber(h.replace) : h.replace;
    if (!search.length) {
      if (!src.trim()) { lines = replace.slice(); done++; } else failed.push({ search: '', why: 'The SEARCH part is empty, so it is not clear where the change goes.', near: '' });
      continue;
    }
    // blank lines around the searched lines don't count, so they don't count in what replaces them either
    const lead = h.search.findIndex((l) => l.trim());
    const tail = h.search.length - lead - search.length;
    for (let k = 0; k < lead && replace.length && !replace[0].trim(); k++) replace = replace.slice(1);
    for (let k = 0; k < tail && replace.length && !replace[replace.length - 1].trim(); k++) replace = replace.slice(0, -1);
    let at = places(lines, search, (l) => l);
    if (!at.length) at = places(lines, search, (l) => l.trimEnd());
    if (!at.length) {
      // same lines, other indentation: the new lines move over by the same amount
      at = places(lines, search, (l) => l.trim());
      if (at.length === 1) {
        const k = search.findIndex((l) => l.trim());
        const has = indentOf(lines[at[0] + k]);
        const wrote = indentOf(search[k]);
        replace = replace.map((l) => (!l.trim() ? l : l.startsWith(wrote) ? has + l.slice(wrote.length) : l));
      }
    }
    // only a part of one line was quoted: fine when that part is in the file exactly once, as whole words
    if (!at.length && search.length === 1) {
      const part = search[0].trim();
      const now = replace.join('\n').trim();
      const edge = (a, b) => /\w/.test(a || '') && /\w/.test(b || '');
      const hits = [];
      lines.forEach((l, i) => { for (let k = l.indexOf(part); k >= 0; k = l.indexOf(part, k + part.length)) if (!edge(l[k - 1], part[0]) && !edge(part[part.length - 1], l[k + part.length])) hits.push({ i, k }); });
      if (part.length >= 6 && hits.length === 1) {
        const { i, k } = hits[0];
        const l = lines[i];
        const there = now.includes(part) && l.includes(now); // it is already like that
        if (!there) lines.splice(i, 1, ...(l.slice(0, k) + now + l.slice(k + part.length)).split('\n'));
        done++;
        continue;
      }
    }
    if (at.length === 1) {
      replace = closeAgain(search, replace);
      replace = unecho(lines, at[0], search.length, replace);
      lines.splice(at[0], search.length, ...replace);
      done++;
    } else if (at.length > 1) {
      failed.push({ search: search.join('\n'), why: `These lines are in the file ${at.length} times (lines ${at.slice(0, 6).map((i) => i + 1).join(', ')}). Add a few lines from above or below so only one place matches.`, near: '' });
    } else if (onlyChanged(lines, search, replace)) {
      lines = onlyChanged(lines, search, replace);
      done++;
    } else if (trimEnds(replace).length && places(lines, trimEnds(replace), (l) => l.trimEnd()).length === 1 && trimEnds(replace).join('').trim().length > 20) {
      done++; // it is already like that
    } else {
      failed.push({ search: search.join('\n'), why: 'These lines are not in the file.', near: nearest(lines, search) });
    }
  }
  return { text: lines.join(eol), done, failed };
}

/**
 * New lines that start with the lines just above the change (or end with the lines just below it)
 * repeat them: small models copy a bit of context into the new part, and the file would have it twice.
 */
function unecho(lines, at, len, replace) {
  const same = (a, b) => a.length && a.every((l, i) => l.trimEnd() === b[i].trimEnd()) && a.some((l) => l.trim()) && a.join('').trim().length > 12;
  let out = replace;
  let above = lines.slice(Math.max(0, at - 60), at);
  while (above.length && !above[above.length - 1].trim()) above = above.slice(0, -1);
  for (let n = Math.min(above.length, out.length - 1); n > 0; n--) {
    if (same(out.slice(0, n), above.slice(-n))) { out = out.slice(n); while (out.length > 1 && !out[0].trim()) out = out.slice(1); break; }
  }
  let below = lines.slice(at + len, at + len + 60);
  while (below.length && !below[0].trim()) below = below.slice(1);
  for (let n = Math.min(below.length, out.length - 1); n > 0; n--) {
    if (same(out.slice(-n), below.slice(0, n))) { out = out.slice(0, -n); while (out.length > 1 && !out[out.length - 1].trim()) out = out.slice(0, -1); break; }
  }
  return out;
}

/**
 * SEARCH lines that are not quite the file (a function written as an arrow, other spaces) but say clearly what changes:
 * with as many lines before as after, only the lines that differ are changed, where they really are in the file.
 * There must be exactly one such place, every changed line must be there as quoted, and most other lines too.
 */
function onlyChanged(lines, search, replace) {
  if (search.length !== replace.length || search.length < 3) return null;
  const t = (l) => String(l).trim();
  const diff = search.map((l, i) => (t(l) !== t(replace[i]) ? i : -1)).filter((i) => i >= 0);
  if (!diff.length || diff.length > 3 || diff.some((i) => t(search[i]).length < 8)) return null;
  const hits = [];
  for (let at = 0; at + search.length <= lines.length; at++) {
    if (!diff.every((i) => t(lines[at + i]) === t(search[i]))) continue;
    const same = search.filter((l, i) => t(lines[at + i]) === t(l)).length;
    if (same >= Math.ceil(search.length * 0.6)) hits.push(at);
  }
  if (hits.length !== 1) return null;
  const out = lines.slice();
  for (const i of diff) {
    const was = out[hits[0] + i];
    out[hits[0] + i] = was.slice(0, was.length - was.trimStart().length) + t(replace[i]);
  }
  return out;
}

/** A file that was cut off, plus its next part. Lines the model repeated from the end of the first part are dropped. */
function append(text, more) {
  const a = String(text || '').replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  const b = String(more || '').replace(/\r\n/g, '\n').split('\n');
  for (let n = Math.min(60, a.length, b.length); n > 0; n--) {
    const same = b.slice(0, n);
    if ((n > 1 || same[0].trim().length > 12) && same.some((l) => l.trim()) && same.every((l, i) => l.trimEnd() === a[a.length - n + i].trimEnd())) return [...a, ...b.slice(n)].join('\n');
  }
  return [...a, ...b].join('\n');
}

/** What the model gets back when changes didn't fit. */
/**
 * A file written again as a whole often misses a function it had before, although its code still calls or exports it.
 * That would crash, so the function comes back as it was. Returns { text, kept: [names] }. JavaScript and TypeScript only.
 */
function keepLost(before, after, rel) {
  const none = { text: after, kept: [] };
  if (!before || !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(rel)) return none;
  const old = before.replace(/\r\n/g, '\n').split('\n');
  const code = after.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const kept = [];
  const parts = [];
  old.forEach((l, i) => {
    const m = l.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([\w$]+)\s*[(<]/);
    if (!m || kept.includes(m[1])) return;
    const n = m[1].replace(/\$/g, '\\$');
    const is = (re) => new RegExp(re, 'm').test(code);
    if (!is(`(?<![.\\w$])${n}(?![\\w$]|\\s*:)`)) return; // nobody needs it anymore
    if (is(`\\b(?:function\\s*\\*?|class|const|let|var|import|type|interface|enum)\\s+${n}(?![\\w$])`) || is(`^\\s*import\\b[^;]*\\b${n}\\b`) || is(`\\b(?:const|let|var)\\s*[{[][^=]*\\b${n}\\b[^=]*[}\\]]\\s*=`)
      || is(`function\\s*\\*?\\s*[\\w$]*\\([^)]*\\b${n}\\b`) || is(`\\b${n}\\b[^()]*\\)?\\s*=>`)) return; // it has that name from somewhere else now
    const end = /\}\s*;?\s*$/.test(l) ? i : old.findIndex((x, k) => k > i && /^\}/.test(x));
    if (end < 0) return;
    let from = i;
    while (from > 0 && /^\s*(?:\/\/|\/\*|\*)/.test(old[from - 1])) from--;
    const part = old.slice(from, end + 1).join('\n');
    parts.push(is(`export\\s*\\{[^}]*\\b${n}\\b`) ? part.replace(/^export\s+(?:default\s+)?/m, '') : part);
    kept.push(m[1]);
  });
  return kept.length ? { text: `${after.replace(/\n+$/, '')}\n\n${parts.join('\n\n')}\n`, kept } : none;
}

/** The text of a file that doesn't exist yet but was written as an edit, or '' when it really is a change. */
function newFile(content, list) {
  const text = String(content || '');
  if (!list.length) return !/^\s*(?:<{5,}|={5,}|>{5,})/m.test(text) && text.trim().split('\n').length >= 2 ? text : '';
  const nothing = (l) => !l.trim() || /^\s*(?:\/\/|#|\/\*|\*|<!--|--|\.\.\.|…)/.test(l);
  if (list.length !== 1) return '';
  const { search, replace } = list[0];
  const twice = replace.length >= 2 && search.join('\n').trim() === replace.join('\n').trim(); // the whole file, as old and as new
  if (!twice && (search.length > 3 || !search.every(nothing))) return '';
  return `${list[0].replace.join('\n').replace(/\n+$/, '')}\n`;
}

function explain(failed) {
  return failed.map((f) => `${f.path}: ${f.why}${f.search ? `\nYou searched for:\n${f.search.split('\n').slice(0, 40).join('\n')}` : ''}${f.near ? `\nThe file really says (the numbers are line numbers, not part of the file):\n${f.near}` : ''}`).join('\n\n');
}

module.exports = { kindOf, insideHunk, hunks, apply, append, keepLost, newFile, explain };
