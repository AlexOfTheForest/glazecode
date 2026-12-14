// GitHub panel: sign in, publish a project, push changes. Works through GitHub's REST API,
// so people don't need Git installed. Talks only to api.github.com, and only when you use it.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const providers = require('./providers');

const API = process.env.GLAZECODE_TEST_GITHUB || 'https://api.github.com';
const LINKS = 'glazecode.github.links'; // { [project folder]: { owner, repo, branch } }
const TOKEN = 'glazecode.githubToken'; // only when someone pastes a token instead of signing in
const OFF = 'glazecode.github.signedOut';
const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 2000;

// Never uploaded, whatever .gitignore says: dependencies, build output, secrets, OS clutter.
const ALWAYS_SKIP_DIRS = new Set(['node_modules', '.git', '.glazecode', '.vscode-test', '.cache', '.next', '.turbo', '__pycache__', '.venv', 'venv']);
const ALWAYS_SKIP_FILES = [/^\.env(\..*)?$/i, /\.pem$/i, /\.key$/i, /^id_(rsa|ed25519|ecdsa)/i, /^\.DS_Store$/, /^Thumbs\.db$/i, /\.log$/i, /^\.npmrc$/i];

// ---------- auth ----------
let context;
let secrets;

async function session(create) {
  if (!create && context.globalState.get(OFF)) return null;
  try {
    return await vscode.authentication.getSession('github', ['repo', 'read:user'], create ? { createIfNone: true } : { silent: true });
  } catch {
    return null;
  }
}

async function token(create) {
  const pasted = await secrets.get(TOKEN);
  if (pasted) return pasted;
  const s = await session(create);
  if (s) await context.globalState.update(OFF, false);
  return s ? s.accessToken : '';
}

async function api(method, route, body, tok) {
  tok = tok || (await token(false));
  if (!tok) throw new Error('Not connected to GitHub.');
  const res = await fetch(route.startsWith('http') ? route : API + route, {
    method,
    headers: { Authorization: `Bearer ${tok}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Glazecode', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.message || `GitHub answered HTTP ${res.status}`);
    e.status = res.status;
    e.details = (data.errors || []).map((x) => x.message || x.code).filter(Boolean).join('; ');
    throw e;
  }
  return data;
}

// ---------- the project's files ----------

/** .gitignore lines -> one test. Covers the common forms: name, dir/, *.ext, /rooted, a/**\/b, !negation. */
function ignoreTest(root) {
  let lines = [];
  try { lines = fs.readFileSync(path.join(root, '.gitignore'), 'utf8').split(/\r?\n/); } catch { /* none */ }
  const rules = lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const neg = l.startsWith('!');
    let p = neg ? l.slice(1) : l;
    const dirOnly = p.endsWith('/');
    if (dirOnly) p = p.slice(0, -1);
    const rooted = p.startsWith('/') || p.slice(0, -1).includes('/');
    p = p.replace(/^\//, '');
    const rx = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(?:.*/)?').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
    return { neg, dirOnly, re: new RegExp(rooted ? `^${rx}(?:/.*)?$` : `(?:^|/)${rx}(?:/.*)?$`) };
  });
  return (rel, isDir) => {
    let out = false;
    for (const r of rules) {
      if (r.dirOnly && !isDir && !rel.includes('/')) continue;
      if (r.re.test(rel)) out = !r.neg;
    }
    return out;
  };
}

const blobSha = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

/** Files that would go to GitHub: { rel -> { full, sha } }, plus what was left out and why. */
function localFiles(root) {
  const ignored = ignoreTest(root);
  const files = new Map();
  const skipped = [];
  const walk = (dir, relDir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (ALWAYS_SKIP_DIRS.has(e.name) || ignored(rel, true)) continue;
        walk(full, rel);
      } else if (e.isFile()) {
        if (ALWAYS_SKIP_FILES.some((r) => r.test(e.name))) { if (/^\.env/i.test(e.name) || /\.(pem|key)$/i.test(e.name)) skipped.push({ rel, why: 'secret' }); continue; }
        if (ignored(rel, false)) continue;
        const size = fs.statSync(full).size;
        if (size > MAX_FILE) { skipped.push({ rel, why: 'too big' }); continue; }
        if (files.size >= MAX_FILES) { skipped.push({ rel, why: 'too many files' }); continue; }
        files.set(rel, { full, sha: blobSha(fs.readFileSync(full)) });
      }
    }
  };
  walk(root, '');
  return { files, skipped };
}

// ---------- remote state and changes ----------

function link(root) { return (context.globalState.get(LINKS, {}) || {})[root] || null; }
async function setLink(root, value) {
  const all = { ...(context.globalState.get(LINKS, {}) || {}) };
  if (value) all[root] = value; else delete all[root];
  await context.globalState.update(LINKS, all);
}

async function remoteTree(l) {
  let ref;
  try {
    ref = await api('GET', `/repos/${l.owner}/${l.repo}/git/ref/heads/${encodeURIComponent(l.branch)}`);
  } catch (e) {
    // 409: the repository has no commits yet; 404: the branch doesn't exist yet
    if (e.status === 409 || e.status === 404) return { empty: true, head: null, tree: null, blobs: new Map() };
    throw e;
  }
  return treeOf(l, ref);
}

async function treeOf(l, ref) {
  if (!ref) ref = await api('GET', `/repos/${l.owner}/${l.repo}/git/ref/heads/${encodeURIComponent(l.branch)}`);
  const commit = await api('GET', `/repos/${l.owner}/${l.repo}/git/commits/${ref.object.sha}`);
  const tree = await api('GET', `/repos/${l.owner}/${l.repo}/git/trees/${commit.tree.sha}?recursive=1`);
  const blobs = new Map(tree.tree.filter((x) => x.type === 'blob').map((x) => [x.path, x.sha]));
  return { head: ref.object.sha, tree: commit.tree.sha, blobs, truncated: !!tree.truncated };
}

function diff(local, remote) {
  const changes = [];
  for (const [rel, f] of local.files) {
    const r = remote.blobs.get(rel);
    if (!r) changes.push({ path: rel, kind: 'A' });
    else if (r !== f.sha) changes.push({ path: rel, kind: 'M' });
  }
  for (const rel of remote.blobs.keys()) {
    if (local.files.has(rel)) continue;
    // a file that is still on disk but now ignored stays on GitHub; only deleted files are removed
    if (!fs.existsSync(path.join(local.root, rel))) changes.push({ path: rel, kind: 'D' });
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/** Upload: blobs for new/changed files, one tree, one commit, move the branch. */
async function commitFiles(l, local, changes, message, base) {
  if (base.empty) {
    // GitHub's Git API refuses to work on a repository without commits: start it with one file.
    const first = changes.find((c) => c.kind !== 'D');
    if (!first) throw new Error('There is nothing to upload yet.');
    const buf = fs.readFileSync(local.files.get(first.path).full);
    await api('PUT', `/repos/${l.owner}/${l.repo}/contents/${first.path.split('/').map(encodeURIComponent).join('/')}`, { message, content: buf.toString('base64'), branch: l.branch });
    const rest = changes.filter((c) => c !== first);
    const now = await remoteTree(l);
    return rest.length ? commitFiles(l, local, rest, message, now) : { html_url: `https://github.com/${l.owner}/${l.repo}` };
  }
  const entries = [];
  const todo = changes.filter((c) => c.kind !== 'D');
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const c = todo[next++];
      const buf = fs.readFileSync(local.files.get(c.path).full);
      const blob = await api('POST', `/repos/${l.owner}/${l.repo}/git/blobs`, { content: buf.toString('base64'), encoding: 'base64' });
      entries.push({ path: c.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  for (const c of changes.filter((x) => x.kind === 'D')) entries.push({ path: c.path, mode: '100644', type: 'blob', sha: null });
  const tree = await api('POST', `/repos/${l.owner}/${l.repo}/git/trees`, base.tree ? { base_tree: base.tree, tree: entries } : { tree: entries });
  const commit = await api('POST', `/repos/${l.owner}/${l.repo}/git/commits`, { message, tree: tree.sha, parents: base.head ? [base.head] : [] });
  await api('PATCH', `/repos/${l.owner}/${l.repo}/git/refs/heads/${encodeURIComponent(l.branch)}`, { sha: commit.sha, force: !base.tree });
  return commit;
}

const slug = (s) => String(s || 'my-project').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || 'my-project';

// ---------- the panel ----------

class GitHubView {
  constructor(ctx, getRoot) {
    context = ctx;
    secrets = ctx.secrets;
    this.getRoot = getRoot;
    this.busy = false;
    let t;
    const soon = () => { clearTimeout(t); t = setTimeout(() => this.refresh(), 1200); };
    ctx.subscriptions.push(
      vscode.workspace.onDidSaveTextDocument(soon),
      vscode.workspace.onDidCreateFiles(soon),
      vscode.workspace.onDidDeleteFiles(soon),
      vscode.authentication.onDidChangeSessions((e) => e.provider.id === 'github' && soon()),
    );
  }

  resolveWebviewView(view) {
    this.view = view;
    const media = vscode.Uri.joinPath(context.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const nonce = crypto.randomBytes(16).toString('base64');
    const uri = (f) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, f));
    view.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${view.webview.cspSource} https://avatars.githubusercontent.com data:;">
<link rel="stylesheet" href="${uri('github.css')}"></head><body><div id="app"></div>
<script nonce="${nonce}" src="${uri('github-ui.js')}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m) => this.onMessage(m));
    view.onDidChangeVisibility(() => view.visible && this.refresh());
  }

  post(m) { if (this.view) this.view.webview.postMessage(m); }

  async onMessage(m) {
    try {
      switch (m.type) {
        case 'ready': case 'refresh': return this.refresh();
        case 'signIn': {
          await context.globalState.update(OFF, false);
          if (!(await token(true))) return this.post({ type: 'error', text: 'GitHub sign-in was cancelled.' });
          return this.refresh();
        }
        case 'useToken': return this.useToken();
        case 'signOut':
          await secrets.delete(TOKEN);
          await context.globalState.update(OFF, true);
          return this.refresh();
        case 'publish': return this.publish(m);
        case 'linkExisting': return this.linkExisting();
        case 'unlink': { const root = this.getRoot(); if (root) await setLink(root, null); return this.refresh(); }
        case 'push': return this.push(String(m.message || ''));
        case 'suggest': return this.suggestMessage();
        case 'open': return m.url && /^https:\/\/github\.com\//.test(m.url) && vscode.env.openExternal(vscode.Uri.parse(m.url));
        case 'openFile': {
          const root = this.getRoot();
          const full = root && path.join(root, String(m.path || ''));
          if (full && !path.relative(root, full).startsWith('..') && fs.existsSync(full)) vscode.window.showTextDocument(vscode.Uri.file(full), { preview: true });
          return;
        }
      }
    } catch (e) {
      this.busy = false;
      this.post({ type: 'error', text: friendly(e) });
      this.refresh();
    }
  }

  async useToken() {
    const t = await vscode.window.showInputBox({
      title: 'GitHub token', password: true, ignoreFocusOut: true,
      prompt: 'Create a token on github.com → Settings → Developer settings → Personal access tokens, with access to your repositories (Contents and Administration: read and write).',
      placeHolder: 'github_pat_… or ghp_…',
    });
    if (!t || !t.trim()) return;
    const me = await api('GET', '/user', null, t.trim());
    await secrets.store(TOKEN, t.trim());
    await context.globalState.update(OFF, false);
    vscode.window.showInformationMessage(`Connected to GitHub as ${me.login}.`);
    this.refresh();
  }

  async refresh() {
    if (!this.view || this.busy) return;
    const tok = await token(false);
    if (!tok) return this.post({ type: 'state', signedIn: false });
    let me;
    try { me = this.me && this.me.tok === tok ? this.me : { tok, ...(await api('GET', '/user', null, tok)) }; } catch (e) {
      if (e.status === 401) { await secrets.delete(TOKEN); return this.post({ type: 'state', signedIn: false, note: 'Your GitHub sign-in expired. Connect again.' }); }
      return this.post({ type: 'state', signedIn: true, offline: true, error: friendly(e) });
    }
    this.me = me;
    const user = { login: me.login, avatar: me.avatar_url, name: me.name || me.login };
    const root = this.getRoot();
    if (!root) return this.post({ type: 'state', signedIn: true, user, project: null });
    const project = { name: path.basename(root), root, hasGit: fs.existsSync(path.join(root, '.git')) };
    const l = link(root);
    if (!l) return this.post({ type: 'state', signedIn: true, user, project, suggestedName: slug(project.name) });
    const local = { ...localFiles(root), root };
    let repo, remote;
    try {
      repo = await api('GET', `/repos/${l.owner}/${l.repo}`);
      remote = await remoteTree(l);
    } catch (e) {
      if (e.status === 404) return this.post({ type: 'state', signedIn: true, user, project, link: l, missing: true, suggestedName: l.repo });
      throw e;
    }
    const changes = diff(local, remote);
    let history = [];
    try { history = (await api('GET', `/repos/${l.owner}/${l.repo}/commits?sha=${encodeURIComponent(l.branch)}&per_page=5`)).map((c) => ({ sha: c.sha.slice(0, 7), message: c.commit.message.split('\n')[0], when: c.commit.author.date, url: c.html_url })); } catch { /* optional */ }
    this.last = { root, l, local, remote, changes };
    this.post({ type: 'state', signedIn: true, user, project, link: l, repo: { url: repo.html_url, private: repo.private, name: repo.full_name }, changes, skipped: local.skipped, history, truncated: remote.truncated });
  }

  async publish({ name, description, isPrivate }) {
    const root = this.getRoot();
    if (!root) return;
    const repoName = slug(name || path.basename(root));
    this.busy = true;
    this.post({ type: 'busy', text: 'Creating the repository…' });
    let repo;
    try {
      repo = await api('POST', '/user/repos', { name: repoName, description: String(description || '').slice(0, 300), private: isPrivate !== false, auto_init: true });
    } catch (e) {
      this.busy = false;
      if (e.status === 422) return this.post({ type: 'error', text: `You already have a repository called "${repoName}". Pick another name, or use "Link an existing repository".` });
      throw e;
    }
    const l = { owner: repo.owner.login, repo: repo.name, branch: repo.default_branch || 'main' };
    // the first commit (GitHub's README) can take a moment to appear
    let remote;
    for (let i = 0; i < 6 && !remote; i++) { try { remote = await remoteTree(l); } catch { await new Promise((r) => setTimeout(r, 800)); } }
    if (!remote) throw new Error('GitHub created the repository but it is not ready yet. Press Refresh in a few seconds.');
    const local = { ...localFiles(root), root };
    const changes = [...local.files.keys()].map((p) => ({ path: p, kind: 'A' }));
    if (!changes.length) { this.busy = false; await setLink(root, l); return this.post({ type: 'error', text: 'The repository is ready, but this project has no files yet. Build something, then push.' }); }
    this.post({ type: 'busy', text: `Uploading ${changes.length} file${changes.length === 1 ? '' : 's'}…` });
    // first upload replaces GitHub's starter README completely (no base tree)
    await commitFiles(l, local, changes, 'First version, made with Glazecode', { head: remote.head, tree: null });
    await setLink(root, l);
    this.busy = false;
    this.post({ type: 'done', text: `Published to ${repo.full_name}`, url: repo.html_url });
    return this.refresh();
  }

  async linkExisting() {
    const root = this.getRoot();
    if (!root) return;
    const repos = await api('GET', '/user/repos?per_page=100&sort=pushed');
    const pick = await vscode.window.showQuickPick(repos.map((r) => ({ label: r.full_name, description: r.private ? 'private' : 'public', detail: r.description || '', r })), { title: 'Link this project to which repository?', placeHolder: 'Pushing replaces what is on GitHub with this project. You will see every change first.', matchOnDetail: true });
    if (!pick) return;
    await setLink(root, { owner: pick.r.owner.login, repo: pick.r.name, branch: pick.r.default_branch || 'main' });
    this.refresh();
  }

  async push(message) {
    if (!this.last || !this.last.changes.length) return this.refresh();
    const { root, l } = this.last;
    this.busy = true;
    this.post({ type: 'busy', text: 'Checking for changes on GitHub…' });
    // build the change list again right before uploading, against the newest GitHub state
    const local = { ...localFiles(root), root };
    const remote = await remoteTree(l);
    const changes = diff(local, remote);
    if (!changes.length) { this.busy = false; return this.refresh(); }
    this.post({ type: 'busy', text: `Uploading ${changes.length} change${changes.length === 1 ? '' : 's'}…` });
    const commit = await commitFiles(l, local, changes, message.trim() || defaultMessage(changes), remote);
    this.busy = false;
    this.post({ type: 'done', text: `Pushed ${changes.length} change${changes.length === 1 ? '' : 's'}`, url: commit.html_url });
    return this.refresh();
  }

  /** Ask the chat model for a one-line commit message, from the file list only (no file contents). */
  async suggestMessage() {
    if (!this.last || !this.last.changes.length) return;
    if (!providers.config().chatModel) return this.post({ type: 'message', text: defaultMessage(this.last.changes) });
    try {
      const list = this.last.changes.slice(0, 60).map((c) => `${c.kind} ${c.path}`).join('\n');
      const out = await providers.chat({
        system: 'Write one short git commit message (max 60 characters, imperative mood, no quotes, no trailing period) for these file changes. A = added, M = modified, D = deleted. Reply with the message only.',
        messages: [{ role: 'user', content: list }], purpose: 'commit message', maxTokens: 40,
      });
      this.post({ type: 'message', text: out.replace(/<think>[\s\S]*?<\/think>/, '').trim().split('\n')[0].replace(/^["'`]|["'`.]$/g, '').slice(0, 72) || defaultMessage(this.last.changes) });
    } catch {
      this.post({ type: 'message', text: defaultMessage(this.last.changes) });
    }
  }
}

function defaultMessage(changes) {
  const n = (k) => changes.filter((c) => c.kind === k).length;
  const parts = [n('A') && `add ${n('A')}`, n('M') && `update ${n('M')}`, n('D') && `remove ${n('D')}`].filter(Boolean);
  const s = parts.join(', ');
  return `${s.charAt(0).toUpperCase()}${s.slice(1)} file${changes.length === 1 ? '' : 's'}`;
}

function friendly(e) {
  const msg = String((e && e.message) || e);
  if (e && e.status === 403 && /rate limit/i.test(msg)) return 'GitHub says: too many requests for now. Try again in a few minutes.';
  if (e && e.status === 403) return `GitHub refused this (${msg}). Your sign-in may not have access to this repository.`;
  if (/fetch failed|ENOTFOUND|ECONN|timeout/i.test(msg)) return 'Could not reach GitHub. Check your internet connection.';
  return e && e.details ? `${msg}: ${e.details}` : msg;
}

module.exports = { GitHubView, ignoreTest, localFiles, blobSha, diff, slug, defaultMessage };
