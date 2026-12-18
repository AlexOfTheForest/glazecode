// What the AI remembers about a project between chats: short facts in .glazecode/memory.md, a plain file the user can
// read, change and delete. The model adds one with a ```remember block, and the chat always shows what was added.
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = '.glazecode/memory.md';
const MAX_FACTS = 40;
const MAX_LENGTH = 240;
const HEAD = `# What the AI remembers about this project

Glazecode's AI writes short notes here and reads them in every chat in this folder.
Change or delete any line. Keep passwords and keys out of it.

`;
const RULE = 'When you learn something about this project that stays true and that its files don\'t show (a decision, how the user wants things done, what was tried and didn\'t work), add a block ```remember with one short fact per line. Only such facts: not what you just did, not what the code already says, never passwords or keys. Most answers need no such block.';

// never written down, even if the model wants to
const SECRET = /\b(?:sk|pk|ghp|gho|github_pat|xox[abp]|AKIA|AIza)[-_A-Za-z0-9]{12,}|-----BEGIN|\b(?:pass(?:word|wd)?|secret|token|api[ _-]?key)\b\s*(?:is|[:=])\s*\S+/i;
const plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function facts(root) {
  if (!root) return [];
  let t = '';
  try { t = fs.readFileSync(path.join(root, FILE), 'utf8'); } catch { return []; }
  return t.split(/\r?\n/).map((l) => (l.match(/^\s*[-*]\s+(.+?)\s*$/) || [])[1]).filter(Boolean).slice(-MAX_FACTS).map((f) => f.slice(0, MAX_LENGTH * 2));
}

/** The facts in an answer's ```remember blocks. */
function parse(md) {
  const out = [];
  for (const m of String(md || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').matchAll(/^[ \t]*```remember[ \t]*\r?\n([\s\S]*?)^[ \t]*```/gm)) {
    for (const raw of m[1].split(/\r?\n/)) {
      const s = raw.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim();
      if (s.length > 5 && !SECRET.test(s)) out.push(s.length > MAX_LENGTH ? `${s.slice(0, MAX_LENGTH - 1)}…` : s);
    }
  }
  return out.slice(0, 5);
}

/** Adds facts that aren't there yet and returns them. The oldest go when there are too many. */
function add(root, list) {
  const have = facts(root);
  const seen = new Set(have.map(plain));
  const fresh = list.filter((f) => { const k = plain(f); return k && !seen.has(k) && seen.add(k); });
  if (!root || !fresh.length) return [];
  const full = path.join(root, FILE);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  let text = '';
  try { text = fs.readFileSync(full, 'utf8'); } catch { /* the first fact */ }
  // what the user wrote around the list stays; only the oldest facts of a full list are dropped
  let drop = have.length + fresh.length - MAX_FACTS;
  if (drop > 0) text = text.split('\n').filter((l) => !(drop > 0 && /^\s*[-*]\s+\S/.test(l) && drop--)).join('\n');
  fs.writeFileSync(full, `${text ? text.replace(/\s*$/, '\n') : HEAD}${fresh.map((f) => `- ${f}`).join('\n')}\n`);
  return fresh;
}

/** What the system prompt says, or ''. */
function prompt(root) {
  const f = facts(root);
  return f.length ? `\n\nWhat you remember about this project from earlier chats (${FILE}; the files win where they disagree):\n${f.map((x) => `- ${x}`).join('\n')}` : '';
}

/** The memory file, made if it isn't there yet. */
function open(root) {
  const full = path.join(root, FILE);
  if (!fs.existsSync(full)) { fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, HEAD); }
  return full;
}

module.exports = { RULE, FILE, facts, parse, add, prompt, open };
