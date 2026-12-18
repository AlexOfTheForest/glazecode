// Agent mode: while the model streams its answer, every code block labelled with a file path
// is written straight into that file, live in the editor. When a file is finished, added lines
// are marked green and removed lines red. Every change can be undone or reviewed as a diff.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const files = require('./files');
const edits = require('./edits');
const langs = require('./langs');
// text, not code: ======= is a heading there, and a much shorter version can be what was asked
const TEXT = /\.(?:md|markdown|mdx|rst|txt|adoc)$/i;

const ORIGINAL_SCHEME = 'glazecode-original';
const originals = new Map(); // fsPath -> original text ('' for a new file)
const marks = new Map(); // fsPath -> { added: number[], removed: {line, lines: string[]}[] }
const writing = new Set(); // files the agent is writing right now
const recalc = new Map();
let addedDeco;
let removedDeco;

// ---------- line diff (LCS); small and dependency-free ----------
function lineDiff(oldText, newText) {
  const a = oldText ? oldText.replace(/\r\n/g, '\n').split('\n') : [];
  const b = newText.replace(/\r\n/g, '\n').split('\n');
  if (a.length && a[a.length - 1] === '') a.pop();
  if (b.length && b[b.length - 1] === '') b.pop();
  const n = a.length;
  const m = b.length;
  if (!n) return { added: b.map((_, i) => i), removed: [] };
  if (n * m > 6e6) return { added: b.map((_, i) => i), removed: [{ line: 0, lines: a }] }; // too big: show as rewrite
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const added = [];
  const removed = [];
  let i = 0;
  let j = 0;
  let pending = null;
  const flush = () => { if (pending) { removed.push(pending); pending = null; } };
  while (i < n && j < m) {
    if (a[i] === b[j]) { flush(); i++; j++; } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      (pending = pending || { line: j, lines: [] }).lines.push(a[i]); i++;
    } else { flush(); added.push(j); j++; }
  }
  while (i < n) (pending = pending || { line: j, lines: [] }).lines.push(a[i++]);
  flush();
  while (j < m) added.push(j++);
  return { added, removed };
}

// ---------- decorations ----------
function register(context) {
  addedDeco = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(169, 196, 127, 0.13)',
    borderColor: '#a9c47f', borderStyle: 'solid', borderWidth: '0 0 0 3px',
    overviewRulerColor: '#a9c47f', overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  removedDeco = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderColor: '#e5735f', borderStyle: 'solid', borderWidth: '1px 0 0 0',
    overviewRulerColor: '#e5735f', overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  context.subscriptions.push(
    addedDeco, removedDeco,
    vscode.workspace.registerTextDocumentContentProvider(ORIGINAL_SCHEME, {
      provideTextDocumentContent: (uri) => originals.get(uri.query) || '',
    }),
    vscode.window.onDidChangeVisibleTextEditors((eds) => eds.forEach(paint)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      const full = e.document.uri.fsPath;
      if (!marks.has(full) || writing.has(full)) return;
      clearTimeout(recalc.get(full));
      recalc.set(full, setTimeout(() => {
        if (!originals.has(full)) return;
        marks.set(full, lineDiff(originals.get(full), e.document.getText()));
        repaint(full);
      }, 250));
    }),
  );
}

function paint(editor) {
  const m = marks.get(editor.document.uri.fsPath);
  if (!m) { editor.setDecorations(addedDeco, []); editor.setDecorations(removedDeco, []); return; }
  const last = Math.max(0, editor.document.lineCount - 1);
  editor.setDecorations(addedDeco, m.added.filter((l) => l <= last).map((l) => new vscode.Range(l, 0, l, 0)));
  editor.setDecorations(removedDeco, m.removed.map((r) => {
    const line = Math.min(r.line, last);
    const md = new vscode.MarkdownString(`**${r.lines.length} line${r.lines.length === 1 ? '' : 's'} removed**\n\n\`\`\`\n${r.lines.join('\n').slice(0, 4000)}\n\`\`\``);
    return {
      range: new vscode.Range(line, 0, line, 0),
      hoverMessage: md,
      renderOptions: { after: { contentText: `   − ${r.lines.length} removed`, color: '#e5735f', fontStyle: 'italic', margin: '0 0 0 1.5em' } },
    };
  }));
}

function repaint(fsPath) {
  for (const ed of vscode.window.visibleTextEditors) if (ed.document.uri.fsPath === fsPath) paint(ed);
}

// ---------- streaming parser ----------
/** Fenced blocks in a (possibly unfinished) answer: [{info, content, closed}] */
function parseStreaming(text, final = false) {
  const t = files.mergeFences(text.replace(/^\s*<think>[\s\S]*?(<\/think>|$)/, ''));
  const lines = t.split('\n');
  const last = lines.length - 1; // the last line may still be arriving
  const blocks = [];
  let cur = null;
  let prose = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const partial = !final && i === last && !t.endsWith('\n');
    if (!cur) {
      if (/^\s*```/.test(line) && !partial) { cur = { info: line.replace(/^\s*```/, '').trim(), body: [], closed: false, before: prose.join('\n') }; prose = []; } else prose.push(line);
    } else if (/^\s*```\s*$/.test(line) && !partial && !(edits.kindOf(cur.info, cur.body.join('\n')) === 'edit' && edits.insideHunk(cur.body))) {
      cur.closed = true; blocks.push(cur); cur = null;
    } else if (!partial) {
      cur.body.push(line);
    }
  }
  if (cur) blocks.push(cur);
  return blocks.map((b) => ({ info: b.info, content: b.body.join('\n'), closed: b.closed, before: b.before }));
}

// ---------- which file does an unlabeled block belong to? ----------
const LANG_EXT = {
  javascriptreact: ['jsx', 'js'], jsx: ['jsx', 'js'], javascript: ['js', 'jsx', 'mjs', 'cjs'], js: ['js', 'jsx', 'mjs', 'cjs'],
  typescriptreact: ['tsx'], tsx: ['tsx'], typescript: ['ts', 'tsx'], ts: ['ts', 'tsx'], html: ['html', 'htm'], css: ['css'],
  scss: ['scss'], json: ['json'], python: ['py'], py: ['py'], vue: ['vue'], svelte: ['svelte'], markdown: ['md'], md: ['md'],
  go: ['go'], golang: ['go'], rust: ['rs'], rs: ['rs'], c: ['c', 'h'], cpp: ['cpp', 'cc', 'cxx', 'hpp', 'h'], 'c++': ['cpp', 'cc', 'hpp', 'h'],
  csharp: ['cs'], cs: ['cs'], 'c#': ['cs'], java: ['java'], kotlin: ['kt', 'kts'], kt: ['kt'], php: ['php'], ruby: ['rb'], rb: ['rb'],
  swift: ['swift'], dart: ['dart'], lua: ['lua'], toml: ['toml'], yaml: ['yaml', 'yml'], yml: ['yml', 'yaml'], xml: ['xml', 'csproj'], sql: ['sql'],
};
const NEVER = /^(sh|bash|shell|zsh|powershell|ps1|cmd|bat|console|terminal|text|txt|plaintext|diff|output|log|files|run|remember)$/i;
const SRC = 'jsx?|tsx?|mjs|cjs|html?|css|scss|json|vue|svelte|py|go|rs|c|h|cpp|cc|hpp|cs|csproj|java|kt|php|rb|swift|dart|lua|toml|ya?ml|sql';
const BARE_PATH = new RegExp(`^(?:[\\w@.\\-]+\\/)+[\\w@.\\-]+\\.(?:${SRC})$`, 'i');
// things with a name like a file: "built in Node.js" is no file name
const PRODUCT = /^(?:node|next|nuxt|vue|react|express|three|d3|p5|chart|angular|ember|backbone|alpine|electron|discord|socket|moment|require|solid)\.js$/i;
const NAME_RE = new RegExp(`[\\w@\\-/]+\\.(?:${SRC}|md)\\b`, 'gi');

/** The file names in a piece of text. */
const fileNames = (text) => (String(text || '').match(NAME_RE) || []).filter((n) => !PRODUCT.test(n));

/**
 * Files a request wants that are not there yet, as [name]. Data files are left out, the program may write them itself,
 * and so is anything the request says no to.
 */
function wantedFiles(text, there) {
  const base = (f) => f.split('/').pop().toLowerCase();
  const have = new Set(there.map(base));
  const t = String(text || '').replace(/```[\s\S]*?```|https?:\/\/\S+/g, ' ');
  const no = new Set(fileNames((t.match(/\b(?:no|not|without|don'?t|never|delete|remove)\b[^.,;:()\n]{0,40}?[\w@\-/]+\.\w+/gi) || []).join(' ')).map(base));
  return [...new Set(fileNames(t).map((n) => n.replace(/^\/+/, '')))].filter((n) => !/\.(?:json|ya?ml|toml|sql|md)$/i.test(n) && !have.has(base(n)) && !no.has(base(n)));
}

/**
 * Path for a block without a path label: a "// src/App.jsx" first line, else the last matching
 * file name in the sentence before it, else (only for a whole-file-sized block) the one file the
 * user attached or had open. Returns '' for "not a file", undefined for "can't tell yet".
 */
function inferPath(b, { hints = [], resolve = (x) => x } = {}) {
  const lang = (b.info || '').trim().split(/\s+/)[0].toLowerCase();
  if (NEVER.test(lang)) return '';
  const exts = LANG_EXT[lang];
  const okExt = (p) => !exts || exts.includes(path.extname(p).slice(1).toLowerCase());
  const lines = b.content.split('\n');
  if (lines.length < 2 && !b.closed) return undefined;
  const m = (lines[0] || '').trim().match(/^(?:\/\/|#|\/\*|<!--|--)\s*(?:file(?:name)?:?\s*)?([\w@.\-/\\]+\.\w+)\s*(?:\*\/|-->)?$/i);
  if (m && okExt(m[1])) return resolve(m[1]);
  if (BARE_PATH.test((lines[0] || '').trim()) && okExt(lines[0].trim())) return resolve(lines[0].trim());
  const names = fileNames(b.before);
  for (let i = names.length - 1; i >= 0; i--) if (okExt(names[i])) return resolve(names[i]);
  if (!b.closed) return undefined;
  const h = exts ? hints.filter((x) => okExt(x.rel)) : [];
  if (h.length === 1 && lines.length >= 8 && lines.length >= h[0].lines * 0.5) return h[0].rel;
  return '';
}

// ---------- a single agent run (one chat answer) ----------
class AgentRun {
  /** @param {{getRoot: () => Promise<string|null>, post: (m: object) => void}} opts */
  constructor(opts) {
    this.opts = opts;
    this.noChange = new Set(); // files with an edit block whose old and new lines are the same
    this.files = new Map(); // rel -> state
    this.text = '';
    this.timer = null;
    this.chain = Promise.resolve();
    this.root = null;
    this.blockPaths = new Map(); // block index -> path ('' = not a file)
    this.handled = new Map(); // block index -> the content already done, so a later block for the same file isn't overwritten by an earlier one
    this.failedEdits = []; // changes whose SEARCH lines didn't fit the file
    this.cutFile = null; // the file the answer stopped in the middle of
  }

  pathFor(b, i) {
    if (this.blockPaths.has(i)) return this.blockPaths.get(i);
    let rel = files.normalize(files.parseInfo(b.info).file || '');
    if (!rel) {
      const root = this.root || (this.opts.peekRoot && this.opts.peekRoot());
      const resolve = (name) => {
        const n = files.normalize(name.replace(/^\/+/, ''));
        if (!n || !root || fs.existsSync(path.join(root, n))) return n;
        const same = files.listProject(root, 400).filter((f) => path.posix.basename(f) === path.posix.basename(n));
        return same.length === 1 ? same[0] : n;
      };
      const r = inferPath(b, { hints: (this.opts.hints || []), resolve });
      if (r === undefined) return undefined;
      rel = files.normalize(r || '');
    }
    // asked for "report.js", written to src/report.js in a project without a src folder: the request counts
    const bare = path.posix.basename(rel);
    const top = this.root || (this.opts.peekRoot && this.opts.peekRoot());
    if (rel !== bare && top && (this.opts.wanted || []).includes(bare) && !fs.existsSync(path.join(top, rel.split('/')[0]))) rel = bare;
    this.blockPaths.set(i, rel);
    return rel;
  }

  update(text) {
    this.text = text;
    if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.queue(false); }, 120);
  }

  queue(final) {
    this.chain = this.chain.then(() => this.flush(final)).catch((e) => this.opts.post({ type: 'agentError', message: e.message }));
    return this.chain;
  }

  async finish(text, { cut = false } = {}) {
    this.cut = cut;
    clearTimeout(this.timer);
    this.timer = null;
    this.text = text;
    await this.queue(true);
    // Model ignored the path convention? Fall back to index.html / style.css / script.js.
    // Only for websites: a lone unlabeled js snippet in an explanation must not become script.js.
    if (!this.files.size) {
      const found = files.extractFiles(text);
      if (found.some((f) => /\.html?$/i.test(f.path))) for (const f of found) await this.applyWhole(f.path, f.content);
    }
    // repairs that look at other files run once the whole answer is on disk
    if (this.opts.repair) {
      for (const st of this.files.values()) {
        const now = st.doc.getText();
        const fixed = this.opts.repair(st.rel, now);
        if (fixed !== now) { await this.write(st, fixed); await this.complete(st); }
      }
    }
    return [...this.files.values()].map((s) => ({ path: s.rel, added: s.added, removed: s.removed, isNew: s.isNew }));
  }

  async flush(final) {
    const blocks = parseStreaming(this.text, final);
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const open = !b.closed;
      if (final) b.closed = true;
      const rel = this.pathFor(b, i);
      if (!rel) continue;
      const kind = edits.kindOf(b.info, b.content);
      if (kind !== 'write') { if (b.closed && !this.handled.has(i)) await this.change(kind, rel, b, i, final && this.cut && i === blocks.length - 1 && open); continue; }
      // nothing in it yet: it could still turn out to be an edit
      if (!b.closed && !b.content.trim()) continue;
      if (this.handled.get(i) === b.content) continue;
      const st = this.files.get(rel) || await this.open(rel, i);
      if (!st) return;
      // the path written as the first line inside the block is a label, not code
      let content = files.unfence(rel, BARE_PATH.test((b.content.split('\n')[0] || '').trim()) ? b.content.slice(b.content.indexOf('\n') + 1) : b.content);
      if (final && open && this.cut) content = this.stopAt(rel, content);
      // leftover lines of an edit block are never code (in markdown ======= is a heading, so only in code)
      if (langs.isCode(rel) && !TEXT.test(rel) && /^(?:<{7} SEARCH|={7}|>{7} REPLACE)[ \t]*$/m.test(content)) content = content.replace(/^(?:<{7} SEARCH|={7}|>{7} REPLACE)[ \t]*\n?/gm, '');
      // a finished file is saved with its last newline: the same block again is nothing new, a later one is written and saved again
      const same = (x) => String(x ?? '').replace(/\n$/, '');
      if (st.done && same(content) === same(st.written)) continue;
      if (st.done) st.done = false;
      if (content !== st.written) await this.write(st, content);
      if ((b.closed || final) && !st.done && !(final && open && this.cut)) {
        // a few lines (or READ lines) in place of a whole file are a piece of it, written as if it were all of it
        const full = (x) => String(x || '').split('\n').filter((l) => l.trim()).length;
        const was = full(st.base);
        if (st.base && langs.isCode(rel) && !TEXT.test(rel) && was >= 20 && full(content) * 3 < was) {
          await this.write(st, st.base);
          this.failedEdits.push({ path: rel, why: `This would put ${full(content)} lines in place of all ${was} lines of the file, so it was not made. To change part of a file use an edit block (<<<<<<< SEARCH, =======, >>>>>>> REPLACE); a file written in a normal code block must be complete.`, search: '', near: '' });
          this.handled.set(i, b.content);
          continue;
        }
        const safe = edits.keepLost(st.base, content, rel);
        if (safe.kept.length) {
          await this.write(st, safe.text);
          this.opts.post({ type: 'notice', text: `Kept ${safe.kept.join(', ')} in ${rel}: the AI left ${safe.kept.length === 1 ? 'it' : 'them'} out, but the file still needs ${safe.kept.length === 1 ? 'it' : 'them'}.` });
        }
      }
      if ((b.closed || final) && !st.done) await this.complete(st);
      if (b.closed) this.handled.set(i, b.content);
    }
  }

  /** The answer ended inside this file: keep the whole lines, and remember where to go on. */
  stopAt(rel, content) {
    const kept = content.replace(/\n?[^\n]*$/, '');
    const lines = kept.split('\n');
    if (lines.length < 30) return content; // so short that writing it again is simpler
    this.cutFile = { rel, lines: lines.length, tail: lines.slice(-12).join('\n') };
    return kept;
  }

  /** An edit or append block: changes the file as it is now. */
  async change(kind, rel, b, i, cut) {
    this.handled.set(i, b.content);
    const root = this.root || await this.opts.getRoot();
    const all = kind === 'edit' ? edits.hunks(b.content) : [];
    // a "change" that changes nothing is no mistake worth asking about
    const list = all.filter((h) => h.search.join('\n').trim() !== h.replace.join('\n').trim());
    // a new file written as a change: complete without any markers, or with a placeholder where the old lines belong
    if (kind === 'edit' && root && !cut && !fs.existsSync(files.safeJoin(root, rel))) {
      const whole = edits.newFile(b.content, all);
      if (whole) { await this.applyWhole(rel, whole); return; }
    }
    if (all.length && !list.length) { this.noChange.add(rel); return; }
    if (kind === 'edit' && !list.length) {
      if (!cut) this.failedEdits.push({ path: rel, why: 'The edit block has no complete change in it. Each one needs the three lines <<<<<<< SEARCH, ======= and >>>>>>> REPLACE.', search: '', near: '' });
      return;
    }
    if (!root || (!fs.existsSync(files.safeJoin(root, rel)) && !(kind === 'append' || list.every((h) => !h.search.join('').trim())))) {
      const same = root ? files.listProject(root, 2000).filter((f) => path.posix.basename(f) === path.posix.basename(rel)) : [];
      this.failedEdits.push(same.length === 1
        ? { path: same[0], why: `You wrote ${rel}, but this file is ${same[0]}.`, search: '', near: '' }
        : { path: rel, isNew: true, why: 'There is no such file in the project. If it is new, write it complete, as a normal code block with its path. If not, check the path.', search: '', near: '' });
      return;
    }
    const there = this.files.get(rel);
    const now = there ? there.doc.getText() : fs.existsSync(files.safeJoin(root, rel)) ? (await vscode.workspace.openTextDocument(vscode.Uri.file(files.safeJoin(root, rel)))).getText() : '';
    let next;
    if (kind === 'append') {
      const part = cut ? this.stopAt(rel, b.content) : b.content;
      next = edits.append(now, part);
      if (this.cutFile && this.cutFile.rel === rel) this.cutFile.lines = next.split('\n').length;
    } else {
      const r = edits.apply(now, list);
      for (const f of r.failed) {
        // the lines may stand in another file: then that is what the model needs to know
        const other = f.search && !f.near ? files.listProject(root, 2000).filter((x) => x !== rel && path.extname(x) === path.extname(rel)).find((x) => { try { return edits.apply(fs.readFileSync(path.join(root, x), 'utf8'), [{ search: f.search.split('\n'), replace: [''] }]).done === 1; } catch { return false; } }) : '';
        this.failedEdits.push({ path: rel, ...f, ...(other ? { why: `These lines are not in this file, they are in ${other}.` } : {}) });
      }
      next = r.text;
      // a block written wrong can leave its own marker lines behind, which breaks the file
      const markers = (s) => (s.match(/^(?:<{7} SEARCH|={7}|>{7} REPLACE)\s*$/gm) || []).length;
      if (next !== now && markers(next) > markers(now)) {
        this.failedEdits.push({ path: rel, why: 'This change would put the lines <<<<<<< SEARCH, ======= or >>>>>>> REPLACE into the file itself, so it was not made.', search: '', near: '' });
        next = now;
      }
    }
    if (next === now) return; // nothing fitted, or it was like that already
    const st = there || await this.open(rel, i);
    if (!st) return;
    st.done = false;
    await this.write(st, next);
    await this.complete(st);
  }

  async applyWhole(rel, content) {
    const st = await this.open(rel);
    if (!st) return;
    await this.write(st, files.unfence(rel, content));
    await this.complete(st);
  }

  async open(rel, block) {
    if (!this.root) {
      this.root = await this.opts.getRoot();
      if (!this.root) return null;
    }
    const full = files.safeJoin(this.root, rel);
    if (this.opts.keep) this.opts.keep(this.root, rel); // the restore point gets the file as it was
    let onDisk = null;
    try { onDisk = fs.readFileSync(full, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    // Changes not yet kept (e.g. an interrupted answer being continued) still diff against the older original.
    const pending = originals.has(full) && marks.has(full);
    const original = pending ? originals.get(full) : (onDisk ?? '');
    if (onDisk === null) { fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, '', { flag: 'a' }); }
    originals.set(full, original);
    marks.delete(full);
    const uri = vscode.Uri.file(full);
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preview: false, preserveFocus: true });
    const st = { rel, full, uri, doc, editor, original, base: onDisk || '', isNew: onDisk === null || (pending && original === ''), written: null, done: false, added: 0, removed: 0 };
    this.files.set(rel, st);
    this.opts.post({ type: 'fileStart', path: rel, isNew: onDisk === null, block });
    return st;
  }

  async write(st, content) {
    const doc = st.doc;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(st.uri, new vscode.Range(0, 0, doc.lineCount, 0), content);
    writing.add(st.full);
    try { await vscode.workspace.applyEdit(edit); } finally { writing.delete(st.full); }
    st.written = content;
    const ed = vscode.window.visibleTextEditors.find((e) => e.document === doc);
    if (ed && !st.done) ed.revealRange(new vscode.Range(doc.lineCount - 1, 0, doc.lineCount - 1, 0), vscode.TextEditorRevealType.Default);
    this.opts.post({ type: 'fileProgress', path: st.rel, lines: content.split('\n').length });
  }

  async complete(st) {
    if (st.written !== null && !st.written.endsWith('\n')) await this.write(st, st.written + '\n');
    await st.doc.save();
    const d = lineDiff(st.original, st.doc.getText());
    marks.set(st.full, d);
    repaint(st.full);
    st.done = true;
    st.added = d.added.length;
    st.removed = d.removed.reduce((s, r) => s + r.lines.length, 0);
    this.opts.post({ type: 'fileDone', path: st.rel, added: st.added, removed: st.removed, isNew: st.isNew });
  }
}

// ---------- actions on finished changes ----------
async function undo(full) {
  if (!originals.has(full)) return false;
  const original = originals.get(full);
  const uri = vscode.Uri.file(full);
  const wasNew = original === '' && !marks.get(full)?.removed.length;
  if (wasNew) {
    for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) if (t.input instanceof vscode.TabInputText && t.input.uri.fsPath === full) await vscode.window.tabGroups.close(t);
    await vscode.workspace.fs.delete(uri, { useTrash: true });
  } else {
    const doc = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(0, 0, doc.lineCount, 0), original);
    await vscode.workspace.applyEdit(edit);
    await doc.save();
  }
  marks.delete(full);
  originals.delete(full);
  repaint(full);
  return true;
}

function keep(full) {
  marks.delete(full);
  originals.delete(full);
  repaint(full);
}

function showDiff(full, rel) {
  const left = vscode.Uri.from({ scheme: ORIGINAL_SCHEME, path: '/' + rel, query: full });
  return vscode.commands.executeCommand('vscode.diff', left, vscode.Uri.file(full), `${rel} (changes by AI)`);
}

module.exports = { wantedFiles, inferPath, register, AgentRun, lineDiff, parseStreaming, undo, keep, showDiff };
