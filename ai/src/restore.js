// Restore points: before a request changes a file for the first time, the file is copied as it was. The copies are on
// disk, so a project can go back to before any of the last requests, also after Glazecode was closed or crashed.
// Only files the AI writes, moves or deletes are kept, not what a command it ran changed.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEEP = 30; // points per project
const MAX_FILE = 5e6;
let base = '';
function init(dir) { base = path.join(dir, 'restore'); }

const home = (root) => path.join(base, crypto.createHash('sha256').update(path.resolve(root).toLowerCase()).digest('hex').slice(0, 16));
const names = (root) => { try { return fs.readdirSync(home(root)).filter((n) => /^\d+\.json$/.test(n)).map((n) => n.slice(0, -5)).sort((a, b) => a - b); } catch { return []; } };
const load = (root, id) => { try { return JSON.parse(fs.readFileSync(path.join(home(root), `${id}.json`), 'utf8')); } catch { return null; } };

function store(p) {
  const dir = home(p.root);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${p.id}.json`);
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(p));
  fs.renameSync(`${f}.tmp`, f); // a crash in the middle never leaves half a point
}

/** A new point for a request. Nothing is written until a file is about to change. */
let last = 0;
function begin(root, text) {
  last = Math.max(Date.now(), last + 1); // two in the same millisecond still have an order
  return { id: String(last), root, text: String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120), when: last, files: {} };
}

/** Keeps `rel` as it is now (null when it isn't there yet), once per point. `data` is given when the file has changed already. */
function keep(p, rel, data) {
  if (!base || !p || Object.prototype.hasOwnProperty.call(p.files, rel)) return;
  let was = data;
  if (was === undefined) {
    const full = path.join(p.root, rel);
    try {
      if (fs.statSync(full).size > MAX_FILE) return;
      was = fs.readFileSync(full);
    } catch (e) { if (e.code !== 'ENOENT') return; was = null; }
  }
  p.files[rel] = was === null ? null : Buffer.from(was).toString('base64');
  store(p);
  const ids = names(p.root);
  for (const id of ids.slice(0, Math.max(0, ids.length - KEEP))) fs.rmSync(path.join(home(p.root), `${id}.json`), { force: true });
}

/** The points of a project, newest first: [{ id, text, when, files: [names] }]. */
function list(root) {
  if (!base || !root) return [];
  return names(root).reverse().map((id) => load(root, id)).filter(Boolean).map((p) => ({ id: p.id, text: p.text, when: p.when, files: Object.keys(p.files) }));
}

/**
 * What every file has to be to get back to before point `id`: Map of name -> Buffer, or null for "not there".
 * Later points are undone too, and for a file in several of them the oldest copy counts.
 */
function target(root, id) {
  const out = new Map();
  for (const n of names(root).filter((x) => Number(x) >= Number(id))) {
    const p = load(root, n);
    for (const [rel, data] of Object.entries((p && p.files) || {})) if (!out.has(rel)) out.set(rel, data === null ? null : Buffer.from(data, 'base64'));
  }
  return out;
}

module.exports = { init, begin, keep, list, target };
