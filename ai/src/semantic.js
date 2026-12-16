// Finds code by meaning in big projects: the project's code is cut into pieces, each turned into a vector by a small
// embedding model on this PC (nomic-embed-text on Ollama by default), and kept on disk. A request is turned into a vector
// the same way, and the closest pieces go into the prompt. Every request shows in the traffic log; no npm packages.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const log = require('./log');
const files = require('./files');
const langs = require('./langs');

// small pieces match a question much better than long ones: on Glazecode's own code, 24 lines found the right
// place for 12 of 12 plain-words questions, 50 lines for 7
const LINES = 24;
const STEP = 18;
const PIECES = `${LINES}/${STEP}`; // an index made with other sizes is made again
const MAX_CHUNK = 2400;
const MAX_CHUNKS = 8000;
const BATCH = 24;

let store = '';
const indexes = new Map(); // root -> { model, files: { rel: { mtime, size, chunks: [{ start, end, v: Float32Array }] } } }
const building = new Map(); // root -> Promise
const queryCache = new Map();

function init(context) {
  store = path.join(context.globalStorageUri.fsPath, 'index');
}

function settings() {
  const c = vscode.workspace.getConfiguration('glazecode');
  return {
    on: c.get('index.enabled', true),
    baseUrl: String(c.get('index.baseUrl', 'http://127.0.0.1:11434/v1') || '').replace(/\/+$/, ''),
    model: c.get('index.model', 'nomic-embed-text'),
  };
}

const fileFor = (root) => path.join(store, `${crypto.createHash('sha1').update(path.resolve(root).toLowerCase()).digest('hex').slice(0, 16)}.json`);

/** nomic-embed-text and similar models are trained with these prefixes and match much better with them. */
const prefix = (model, kind) => (/nomic|snowflake|mxbai|e5|bge/i.test(model) ? (kind === 'query' ? 'search_query: ' : 'search_document: ') : '');

/** Vectors for a list of texts, from the embedding server (OpenAI-compatible /embeddings, which Ollama and LM Studio offer). */
async function embed(texts, kind = 'doc', signal) {
  const s = settings();
  const url = `${s.baseUrl}/embeddings`;
  const body = { model: s.model, input: texts.map((t) => prefix(s.model, kind) + t) };
  const headers = { 'Content-Type': 'application/json' };
  const cfg = vscode.workspace.getConfiguration('glazecode');
  if (String(cfg.get('baseUrl', '')).replace(/\/+$/, '') === s.baseUrl) {
    const key = await require('./providers').getApiKey(s.baseUrl).catch(() => '');
    if (key) headers.Authorization = `Bearer ${key}`;
  }
  const entry = log.start({ purpose: kind === 'query' ? 'index search' : 'index', url, headers, body });
  try {
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: signal || AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const j = await res.json();
    const out = (j.data || []).sort((a, b) => (a.index || 0) - (b.index || 0)).map((d) => unit(d.embedding));
    if (out.length !== texts.length) throw new Error(`the server sent ${out.length} vectors for ${texts.length} texts`);
    log.finish(entry, { response: `${out.length} vectors of ${out[0] ? out[0].length : 0} numbers`, status: res.status });
    return out;
  } catch (e) {
    log.finish(entry, { error: e.message });
    throw e;
  }
}

function unit(arr) {
  const v = Float32Array.from(arr);
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Pieces of about 50 lines that overlap by 10, each with its path so the vector knows where it lives. */
function chunks(rel, text) {
  const lines = text.split('\n');
  const out = [];
  for (let start = 0; start < lines.length; start += STEP) {
    const end = Math.min(lines.length, start + LINES);
    const body = lines.slice(start, end).join('\n');
    if (body.trim()) out.push({ start: start + 1, end, text: `${rel}\n${body}`.slice(0, MAX_CHUNK) });
    if (end === lines.length) break;
  }
  return out;
}

/** The files worth indexing: code and text that explains it, no lock files or generated files. */
function indexable(root) {
  return files.listProject(root, 6000).filter((rel) => !files.LOCK.test(rel) && (langs.isCode(rel) || /\.(md|txt)$/i.test(rel)));
}

function load(root) {
  if (indexes.has(root)) return indexes.get(root);
  let idx = null;
  try {
    const raw = JSON.parse(fs.readFileSync(fileFor(root), 'utf8'));
    if (raw.model === settings().model && raw.pieces === PIECES) {
      for (const f of Object.values(raw.files)) f.chunks = f.chunks.map((c) => ({ start: c.start, end: c.end, v: vector(c.v) }));
      idx = raw;
    }
  } catch { /* none yet */ }
  idx = idx || { model: settings().model, pieces: PIECES, files: {} };
  indexes.set(root, idx);
  return idx;
}

/** A stored vector: base64 of its float32 bytes. Small Buffers share one pool, so copy out exactly its own bytes. */
function vector(b64) {
  const b = Buffer.from(b64, 'base64');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

function save(root, idx) {
  const out = { model: idx.model, pieces: PIECES, files: {} };
  for (const [rel, f] of Object.entries(idx.files)) out.files[rel] = { mtime: f.mtime, size: f.size, chunks: f.chunks.map((c) => ({ start: c.start, end: c.end, v: Buffer.from(c.v.buffer, c.v.byteOffset, c.v.byteLength).toString('base64') })) };
  fs.mkdirSync(store, { recursive: true });
  const tmp = `${fileFor(root)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out));
  fs.renameSync(tmp, fileFor(root));
}

/** Files that are new or changed since they were indexed, and ones that are gone. */
function changes(root, idx) {
  const now = indexable(root);
  const todo = [];
  for (const rel of now) {
    let st;
    try { st = fs.statSync(path.join(root, rel)); } catch { continue; }
    const f = idx.files[rel];
    if (!f || f.mtime !== st.mtimeMs || f.size !== st.size) todo.push({ rel, mtime: st.mtimeMs, size: st.size });
  }
  const keep = new Set(now);
  const gone = Object.keys(idx.files).filter((rel) => !keep.has(rel));
  return { todo, gone };
}

/**
 * Brings the index up to date: only new and changed files are embedded again. Runs once per project at a time.
 * progress(done, total) is called as it goes.
 */
function update(root, progress = () => {}) {
  if (building.has(root)) return building.get(root);
  const job = (async () => {
    const idx = load(root);
    const { todo, gone } = changes(root, idx);
    for (const rel of gone) delete idx.files[rel];
    let total = Object.values(idx.files).reduce((n, f) => n + f.chunks.length, 0);
    const pieces = [];
    for (const f of todo) {
      let text = '';
      try { text = fs.readFileSync(path.join(root, f.rel), 'utf8'); } catch { continue; }
      if (text.includes('\u0000')) continue;
      for (const c of chunks(f.rel, text)) pieces.push({ f, c });
    }
    const fresh = new Map();
    let done = 0;
    for (let i = 0; i < pieces.length && total + done < MAX_CHUNKS; i += BATCH) {
      const batch = pieces.slice(i, i + BATCH);
      const vecs = await embed(batch.map((p) => p.c.text));
      batch.forEach((p, k) => {
        if (!fresh.has(p.f.rel)) fresh.set(p.f.rel, { mtime: p.f.mtime, size: p.f.size, chunks: [] });
        fresh.get(p.f.rel).chunks.push({ start: p.c.start, end: p.c.end, v: vecs[k] });
      });
      done += batch.length;
      progress(done, pieces.length);
    }
    // a file counts as indexed only when all its pieces are in
    for (const [rel, f] of fresh) if (f.chunks.length === pieces.filter((p) => p.f.rel === rel).length) idx.files[rel] = f;
    for (const f of todo) if (!fresh.has(f.rel) && !pieces.some((p) => p.f.rel === f.rel)) idx.files[f.rel] = { mtime: f.mtime, size: f.size, chunks: [] };
    total = Object.values(idx.files).reduce((n, f) => n + f.chunks.length, 0);
    if (todo.length || gone.length) save(root, idx);
    return { files: Object.keys(idx.files).length, chunks: total, embedded: done };
  })().finally(() => building.delete(root));
  building.set(root, job);
  return job;
}

/** True when the embedding model can be reached. Checked once a minute at most. */
let reach = { at: 0, ok: false, why: '' };
async function available() {
  const s = settings();
  if (!s.on) return false;
  if (Date.now() - reach.at < 60000) return reach.ok;
  reach = { at: Date.now(), ok: false, why: '' };
  const entry = log.start({ purpose: 'index check', method: 'GET', url: `${s.baseUrl}/models`, headers: {} });
  try {
    const res = await fetch(`${s.baseUrl}/models`, { signal: AbortSignal.timeout(3000) });
    const j = res.ok ? await res.json() : {};
    const ids = (j.data || j.models || []).map((m) => String(m.id || m.name || ''));
    reach.ok = ids.some((id) => id === s.model || id.split(':')[0] === s.model.split(':')[0]);
    reach.why = reach.ok ? '' : 'missing';
    log.finish(entry, { response: ids.join('\n'), status: res.status });
  } catch (e) { reach.why = 'offline'; log.finish(entry, { error: e.message }); }
  return reach.ok;
}

/** The pieces of code closest in meaning to the text, best first. Only files that are indexed and unchanged count. */
async function search(root, text, k = 8) {
  const idx = load(root);
  if (!Object.keys(idx.files).length) return [];
  const q = String(text || '').slice(0, 2000);
  let qv = queryCache.get(q);
  if (!qv) {
    [qv] = await embed([q], 'query', AbortSignal.timeout(15000));
    queryCache.set(q, qv);
    if (queryCache.size > 50) queryCache.delete(queryCache.keys().next().value);
  }
  const hits = [];
  for (const [rel, f] of Object.entries(idx.files)) for (const c of f.chunks) if (c.v.length === qv.length) hits.push({ rel, start: c.start, end: c.end, score: dot(qv, c.v) });
  hits.sort((a, b) => b.score - a.score);
  // neighbouring pieces of the same file become one
  const out = [];
  for (const h of hits) {
    const near = out.find((o) => o.rel === h.rel && h.start <= o.end + 1 && h.end >= o.start - 1);
    if (near) { near.start = Math.min(near.start, h.start); near.end = Math.max(near.end, h.end); continue; }
    out.push({ ...h });
    if (out.length >= k) break;
  }
  return out;
}

/** The found pieces as prompt text, read fresh from disk, within the budget; parts already shown are left out. */
function excerpts(root, hits, budget, shown = '') {
  let text = '';
  for (const h of hits) {
    if (shown.includes(`\`\`\`${path.extname(h.rel).slice(1)} ${h.rel}\n`)) continue; // the whole file is shown already
    let lines;
    try { lines = fs.readFileSync(path.join(root, h.rel), 'utf8').split('\n'); } catch { continue; }
    const body = lines.slice(h.start - 1, h.end).join('\n');
    const block = `${h.rel}, lines ${h.start}-${Math.min(h.end, lines.length)}:\n\`\`\`\n${body}\n\`\`\`\n`;
    if (text.length + block.length > budget) continue;
    text += block;
  }
  return text;
}

function status() { return { ...reach, model: settings().model, baseUrl: settings().baseUrl }; }

module.exports = { init, settings, available, update, search, excerpts, chunks, dot, unit, status, embed, _reset: () => { indexes.clear(); reach = { at: 0, ok: false, why: '' }; } };
