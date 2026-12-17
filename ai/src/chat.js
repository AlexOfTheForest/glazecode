// The chat panel (sidebar webview). The UI lives in media/chat.js + media/chat.css.
const vscode = require('vscode');
const path = require('path');
const os = require('os');
const fsp = require('fs');
const crypto = require('crypto');
const providers = require('./providers');
const inlineEdit = require('./inlineEdit');
const files = require('./files');
const preview = require('./preview');
const agent = require('./agent');
const connections = require('./connections');
const updater = require('./updater');
const welcome = require('./welcome');
const extapi = require('./extapi');
const devserver = require('./devserver');
const project = require('./project');
const chats = require('./chats');
const planner = require('./plan');
const website = require('./website');
const hints = require('./hints');
const autofix = require('./autofix');
const stats = require('./stats');
const langs = require('./langs');
const runner = require('./runner');
const commands = require('./commands');
const semantic = require('./semantic');

const CONTINUE_PROMPT = 'Your previous answer was cut off. Continue exactly where you stopped. If you were in the middle of a file, write that WHOLE file again in a new code block with its path (the cut-off version is incomplete). Do not repeat files that were already complete and do not repeat your intro sentence.';
const SAVE_KEY = 'glazecode.chat';
const MODE_KEY = 'glazecode.chatMode';
const RECENT_KEY = 'glazecode.recentProjects';
const FRESH_KEY = 'glazecode.freshChat'; // set before the window reloads into another project
const LOOKS_KEY = 'glazecode.recentLooks'; // what the last websites looked like, so the next one differs
const ASK_RULES = [
  'You are in Ask mode: answer questions and explain, but do not change the project.',
  'Never label a code block with a file path, so nothing is written to disk. Show code only as examples.',
].join(' ');
const REVIEW_PROMPT = (goal) => [
  `You are the reviewer on a team. The builders have finished this request: "${goal}".`,
  'The current project files are shown above. Check them against the request: missing parts, files that reference each other wrongly, errors, broken layout on phones, poor contrast or missing alt texts.',
  'If everything is fine, say so in one sentence and write no files.',
  'Otherwise fix the problems: output only the files you change, each one complete, then list what you fixed in at most 5 short lines.',
].join(' ');
const COMPACT_PROMPT = [
  'You compress a conversation between a user and a coding assistant so it can continue with less context.',
  'Write a summary of at most 400 words, in the language the user writes in, with these parts:',
  'Goal (what the user wants overall), Done so far (files created or changed, with their paths), Decisions and preferences (stack, style, things the user asked for or rejected), Open problems, Next step.',
  'Keep file paths, names, versions and error messages exact. No greetings, no code blocks longer than 5 lines.',
].join(' ');
const MAX_REPAIRS = 3;
const PROJECTS = path.join(os.homedir(), 'Documents', 'Glazecode Projects');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stripThink = (t) => t.replace(/^\s*<think>[\s\S]*?(<\/think>\s*|$)/, '');

/** A plan saved while running was cut off by a closed window: show it as paused. */
/** The folder open in the editor, or null. */
function openFolder() {
  const ws = vscode.workspace.workspaceFolders;
  return Array.isArray(ws) && ws.length && typeof ws[0].uri.fsPath === 'string' ? ws[0].uri.fsPath : null;
}

function restorePlan(p) {
  if (!p || !Array.isArray(p.steps)) return null;
  if (p.state === 'running' || p.state === 'planning') {
    if (!p.steps.length) return null;
    p.state = 'paused';
    const s = p.steps[p.index];
    if (s && s.status === 'active') s.status = 'paused';
  }
  return p;
}

const DEFAULT_SYSTEM = [
  'You are Glazecode, an AI coding assistant built into a code editor.',
  'Be concise and concrete. Use fenced code blocks with a language tag for code.',
  'When changing existing code, show the full updated function or section so it can be applied directly.',
  'If the provided context is not enough, say what is missing instead of guessing.',
].join(' ');

class ChatViewProvider {
  constructor(context) {
    this.context = context;
    this.messages = []; // [{role, content, display, contextLabels}]
    this.attachments = []; // [{label, uri}]
    this.includeEditor = true;
    this.busy = null;
    this.runs = new Map(); // runId -> AgentRun
    this.runSeq = 0;
    this.repairAttempt = 0;
    this.netRetries = 0;
    this.verifyToken = 0;
    this.turn = 0;
    this.pendingCommands = null;
    this.cmdSeq = 0;
    this.contextFiles = [];
    this.plan = null; // step-by-step mode: { goal, steps: [{text, status}], index, state }
    this.lastOutcome = null; // how the last answer ended: ok | cut | stopped | failed
    this.goodFiles = null; // { root, files: Map rel -> text }: the project the last time it ran without errors
    this.redoStep = false; // the plan step was rolled back and is written again
    this.mode = String(context.globalState.get(MODE_KEY) || 'agent'); // agent | ask | custom:<name>
    this.projectRoot = null; // where chat-created files go when no folder is open
    // Restore the last chat so a closed window or crash doesn't lose it.
    const fresh = context.globalState.get(FRESH_KEY);
    if (fresh) context.globalState.update(FRESH_KEY, undefined);
    const saved = fresh ? null : context.globalState.get(SAVE_KEY);
    this.chatId = (saved && saved.id) || chats.newId();
    if (saved && Array.isArray(saved.messages)) {
      this.messages = saved.messages;
      if (saved.projectRoot && fsp.existsSync(saved.projectRoot)) this.projectRoot = saved.projectRoot;
      this.plan = restorePlan(saved.plan);
    }
    let timer;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(() => this.pushContext(), 150); };
    context.subscriptions.push(
      updater.onDidChange(() => this.pushUpdate()),
      extapi.onDidChange(() => this.pushModes()),
      vscode.window.onDidChangeActiveTextEditor(refresh),
      vscode.window.onDidChangeTextEditorSelection(refresh),
      vscode.workspace.onDidSaveTextDocument(refresh),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (!e.affectsConfiguration('glazecode')) return;
        this.pushModel();
        if (e.affectsConfiguration('glazecode.agents')) this.pushModes();
        if (e.affectsConfiguration('glazecode.update')) this.pushUpdate();
        clearTimeout(this.rememberTimer);
        this.rememberTimer = setTimeout(() => connections.rememberCurrent(context.globalState), 400);
      }),
    );
  }

  // The project folder also drives the Explorer's "Project" section.
  get projectRoot() { return this._projectRoot; }
  set projectRoot(v) { this._projectRoot = v; project.setRoot(v); }

  resolveWebviewView(view) {
    this.view = view;
    this.pushUpdate();
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((m) => this.onMessage(m));
  }

  post(msg) { if (this.view) this.view.webview.postMessage(msg); }

  /** A new Glazecode release: a banner at the top of the chat and a badge on the chat icon. */
  pushUpdate() {
    const up = updater.available();
    const show = up && up.version !== this.updateLater;
    if (this.view) this.view.badge = up ? { value: 1, tooltip: `Glazecode ${up.version} is available` } : undefined;
    this.post({ type: 'update', version: show ? up.version : null, current: updater.currentVersion(), busy: updater.busy() });
  }

  async reveal() {
    await vscode.commands.executeCommand('glazecode.chat.focus');
    this.post({ type: 'focus' });
  }

  /** Put text in the chat box without sending it (used by the tour). */
  async prefill(text) {
    await this.reveal();
    this.pendingPrefill = text; // in case the chat view is still loading
    this.post({ type: 'prefill', text });
    setTimeout(() => { this.pendingPrefill = null; }, 5000);
  }

  clear() {
    this.projectRoot = null; // a new chat starts a new project (unless a folder is open)
    this.noInfer = true;
    if (this.busy) this.busy.abort();
    this.dropCommands();
    this.save(); // the old chat stays in the history
    this.chatId = chats.newId();
    this.plan = null;
    this.messages = [];
    this.attachments = [];
    this.save();
    this.post({ type: 'cleared' });
    this.pushContext();
    this.pushProject();
  }

  /** Which project the chat works in, and the ones it can switch to. */
  pushProject() {
    const open = openFolder();
    const cur = open || this.projectRoot;
    if (cur) this.rememberProject(cur);
    const seen = new Set(cur ? [cur.toLowerCase()] : []);
    const recent = [];
    const add = (p) => { if (p && !seen.has(p.toLowerCase()) && fsp.existsSync(p)) { seen.add(p.toLowerCase()); recent.push(p); } };
    for (const p of this.context.globalState.get(RECENT_KEY) || []) add(p);
    // projects made in the chat before this list existed
    try {
      fsp.readdirSync(PROJECTS, { withFileTypes: true }).filter((e) => e.isDirectory())
        .map((e) => path.join(PROJECTS, e.name)).map((p) => [p, fsp.statSync(p).mtimeMs]).sort((a, b) => b[1] - a[1]).forEach(([p]) => add(p));
    } catch { /* none yet */ }
    this.post({
      type: 'project',
      current: cur ? { name: path.basename(cur), path: cur, open: !!open } : null,
      recent: recent.slice(0, 6).map((p) => ({ name: path.basename(p), path: p })),
    });
  }

  rememberProject(p) {
    const list = (this.context.globalState.get(RECENT_KEY) || []).filter((x) => x.toLowerCase() !== p.toLowerCase());
    if (list[0] === p) return;
    this.context.globalState.update(RECENT_KEY, [p, ...list].slice(0, 12));
  }

  async pickFolder() {
    const got = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Open project', title: 'Choose a project folder' });
    if (got && got[0]) await this.openProject(got[0].fsPath);
  }

  /** Work in another folder: the window opens it (that is how the editor shows its files), with a new chat. */
  async openProject(dir) {
    if (!dir || !fsp.existsSync(dir)) { this.pushProject(); return; }
    const open = openFolder();
    if (open && open.toLowerCase() === dir.toLowerCase()) return;
    if (this.busy) this.busy.abort();
    this.save();
    this.rememberProject(dir);
    await this.context.globalState.update(FRESH_KEY, true);
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), { forceNewWindow: false });
  }

  /** A new chat whose first request makes a new, empty project folder. */
  async startFromScratch() {
    if (openFolder()) {
      if (this.busy) this.busy.abort();
      this.save();
      await this.context.globalState.update(FRESH_KEY, true);
      await vscode.commands.executeCommand('workbench.action.closeFolder');
      return;
    }
    this.clear();
  }

  /** The few latest chats, shown on the empty chat screen. */
  pushRecent() {
    const items = chats.list(this.context.globalState).filter((x) => x.id !== this.chatId).slice(0, 4)
      .map((x) => ({ id: x.id, title: x.title, when: chats.ago(x.updated), project: x.projectRoot ? path.basename(x.projectRoot) : '' }));
    this.post({ type: 'recent', items });
  }

  pushHistory() {
    this.post({ type: 'history', items: this.messages.map((x) => ({ role: x.role, text: x.display ?? x.content, contextLabels: x.contextLabels, kind: x.kind, interrupted: x.interrupted, errors: x.errors, compacted: x.compacted })) });
    if (this.plan) this.postPlan();
  }

  postPlan() { this.post({ type: 'plan', plan: this.plan }); }

  /** Pick an earlier chat (or delete one) from the history. */
  async showChats() {
    this.save();
    const qp = vscode.window.createQuickPick();
    const del = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Delete this chat' };
    const fill = () => {
      const items = [{ label: '$(add) New chat', id: null }];
      for (const c of chats.list(this.context.globalState)) {
        const n = c.messages.filter((m) => m.role === 'user' && m.kind !== 'repair').length;
        items.push({
          label: (c.id === this.chatId ? '$(comment-discussion) ' : '$(comment) ') + c.title,
          description: [c.id === this.chatId ? 'open now' : '', c.projectRoot ? path.basename(c.projectRoot) : ''].filter(Boolean).join(' · '),
          detail: `${chats.ago(c.updated)} · ${n} question${n === 1 ? '' : 's'}`,
          id: c.id,
          buttons: [del],
        });
      }
      qp.items = items;
    };
    qp.title = 'Chat history (stored only on this PC)';
    qp.placeholder = 'Search earlier chats';
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    fill();
    qp.onDidTriggerItemButton(async (e) => {
      if (e.item.id === this.chatId) { qp.hide(); const old = e.item.id; this.clear(); return chats.remove(this.context.globalState, old); }
      await chats.remove(this.context.globalState, e.item.id);
      fill();
    });
    qp.onDidAccept(() => {
      const pick = qp.selectedItems[0];
      qp.hide();
      if (!pick) return;
      if (pick.id === null) return this.clear();
      return this.openChat(pick.id);
    });
    qp.onDidHide(() => qp.dispose());
    qp.show();
  }

  openChat(id) {
    if (id === this.chatId) return;
    const c = chats.get(this.context.globalState, id);
    if (!c) return;
    if (this.busy) this.busy.abort();
    this.save();
    this.chatId = c.id;
    this.messages = c.messages.slice();
    this.attachments = [];
    this.runs.clear();
    this.noInfer = true;
    this.projectRoot = c.projectRoot && fsp.existsSync(c.projectRoot) ? c.projectRoot : null;
    this.plan = restorePlan(c.plan);
    this.save();
    this.pushHistory();
    this.pushContext();
  }

  pushModel() {
    const c = providers.config();
    let host = c.baseUrl;
    try { host = new URL(c.baseUrl).host; } catch { /* keep raw */ }
    this.post({ type: 'model', model: c.chatModel, host });
  }

  // ---------- models and modes ----------

  /** The model menu: what we know right away, then again once each server has said what it has. */
  async pushModels() {
    const state = this.context.globalState;
    await connections.rememberCurrent(state);
    const stale = connections.list(state).filter((c) => !c.checked || Date.now() - c.checked > 60000);
    this.post({ type: 'models', groups: connections.menu(state), final: !stale.length });
    if (!stale.length) return;
    await Promise.allSettled(stale.map((c) => connections.refresh(state, c.baseUrl)));
    this.post({ type: 'models', groups: connections.menu(state), final: true });
  }

  agents() {
    const list = vscode.workspace.getConfiguration('glazecode').get('agents', []);
    const seen = new Set();
    const own = (Array.isArray(list) ? list : []).filter((a) => a && typeof a.name === 'string' && a.name.trim() && !seen.has(a.name.trim()) && seen.add(a.name.trim()))
      .map((a) => ({ ...a, name: a.name.trim(), mode: a.mode === 'ask' ? 'ask' : 'agent' }));
    // agents added by extensions come after the user's own; a name the user already uses wins
    return [...own, ...extapi.agents().filter((a) => !seen.has(a.name))];
  }

  /** { base: 'agent' | 'ask', agent: the custom agent or null } */
  currentMode() {
    if (this.mode === 'ask') return { base: 'ask', agent: null };
    if (this.mode === 'team') return { base: 'agent', agent: null, team: true };
    if (this.mode.startsWith('custom:')) {
      const a = this.agents().find((x) => x.name === this.mode.slice(7));
      if (a) return { base: a.mode, agent: a };
    }
    return { base: 'agent', agent: null };
  }

  pushModes() {
    const cur = this.currentMode();
    const id = cur.agent ? `custom:${cur.agent.name}` : cur.team ? 'team' : cur.base;
    this.post({ type: 'modes', mode: id, agents: this.agents().map((a) => ({ id: `custom:${a.name}`, name: a.name, base: a.mode, desc: String(a.instructions || '').split('\n')[0].slice(0, 90), model: a.model || '', from: a.from || '' })), commands: extapi.commands().map((c) => ({ name: c.name, description: c.description, arg: c.arg })) });
  }

  async setMode(id) {
    if (!['agent', 'ask', 'team'].includes(id) && !this.agents().some((a) => `custom:${a.name}` === id)) return;
    this.mode = id;
    await this.context.globalState.update(MODE_KEY, id);
    const a = this.currentMode().agent;
    if (a && a.model) {
      const server = a.server || providers.config().baseUrl;
      await connections.remember(this.context.globalState, { baseUrl: server, model: a.model });
      await connections.use(this.context.globalState, server, a.model);
    }
    this.pushModes();
  }

  /** Team mode: the model (and server) for one role, or {} for the model in use. */
  async teamTarget(role) {
    if (!role) return {};
    const t = vscode.workspace.getConfiguration('glazecode').get('team', {}) || {};
    const r = t[role] || {};
    if (!r.model) return { who: role };
    const server = r.server && r.server !== providers.config().baseUrl ? await connections.server(this.context.globalState, r.server) : null;
    if (r.server && r.server !== providers.config().baseUrl && !server) return { who: role }; // that server was removed: use the current one
    return { who: role, model: r.model, ...(server ? { server } : {}) };
  }

  /** Team mode, after the builders: one more pass that checks the whole project and fixes what it finds. */
  async teamReview(goal) {
    const t = vscode.workspace.getConfiguration('glazecode').get('team', {}) || {};
    if (t.review === false || this.lastOutcome !== 'ok' || !this.root()) return;
    if (this.plan && this.plan.state !== 'done') return;
    if (this.messages.length && this.messages[this.messages.length - 1].role === 'user') this.messages.pop();
    this.messages.push({ role: 'user', content: REVIEW_PROMPT(goal), display: 'Checking the whole project', kind: 'review' });
    this.post({ type: 'user', text: 'Checking the whole project', kind: 'review' });
    this.reviewing = true;
    try { await this.answer(0); } finally { this.reviewing = false; }
  }

  async runExtensionCommand(c, args) {
    let out;
    try {
      out = await c.run(args, { projectFolder: this.root(), model: providers.config().chatModel });
    } catch (e) {
      this.post({ type: 'notice', text: `/${c.name} failed: ${String((e && e.message) || e).split('\n')[0]}` });
      return;
    }
    // text that comes back is sent as a normal message (never as another command)
    if (typeof out === 'string' && out.trim()) return this.send(out.trim().replace(/^\/+/, ''));
  }

  /** What the model sees: compacted messages are replaced by their summary. */
  apiMessages() {
    let live = this.messages.filter((x) => !x.compacted);
    // In a running plan the model sees the plan and the current step, not the earlier steps' answers: the plan
    // marks them done and their files are on disk. Small models otherwise copy the shape of old answers.
    const current = live.map((x) => x.kind).lastIndexOf('step');
    const planAt = live.map((x) => x.kind).lastIndexOf('plan');
    if (this.plan && this.plan.state === 'running' && current > planAt && planAt >= 0) live = [...live.slice(0, planAt + 1), ...live.slice(current)];
    // The newest answer stays whole (a cut-off file has to be continued); older ones drop the files they wrote.
    const newest = live.map((x) => x.role).lastIndexOf('assistant');
    const newestUser = live.map((x) => x.role).lastIndexOf('user');
    const slim = !!this.root() && this.currentMode().base !== 'ask';
    return live.map(({ role, content, kind, display }, i) => {
      // an earlier step's long instruction becomes its title: the current step repeats the plan anyway
      if (role === 'user' && kind === 'step' && i !== newestUser && display) return { role, content: display };
      return { role, content: slim && role === 'assistant' && i !== newest ? files.withoutWrittenFiles(content) : content };
    });
  }

  /** /compact: replace the chat so far with a short summary, so long chats fit small models again. */
  async compact(focus) {
    if (this.busy) { this.post({ type: 'notice', text: 'Wait until the answer is finished, then compact.' }); return; }
    const live = this.messages.filter((x) => !x.compacted && x.kind !== 'summary-ack');
    if (live.filter((x) => x.role === 'assistant').length < 2) { this.post({ type: 'notice', text: 'This chat is still short, so there is nothing to compact yet.' }); return; }
    if (!providers.config().chatModel) { this.post({ type: 'error', message: 'No model connected yet.', configure: true }); return; }
    const ctl = new AbortController();
    this.busy = ctl;
    this.post({ type: 'compacting', on: true });
    const transcript = live.map((x) => `${x.role === 'user' ? 'USER' : 'ASSISTANT'}:\n${x.content}`).join('\n\n---\n\n');
    let summary = '';
    let failed = null;
    try {
      for await (const d of providers.streamChat({
        system: COMPACT_PROMPT,
        messages: [{ role: 'user', content: `${focus ? `Pay special attention to: ${focus}\n\n` : ''}The conversation:\n\n${transcript.slice(-100000)}` }],
        purpose: 'compact',
        maxTokens: 1500,
        signal: ctl.signal,
      })) summary += d;
    } catch (e) { failed = e; }
    this.busy = null;
    this.post({ type: 'compacting', on: false });
    summary = stripThink(summary).trim();
    if (failed || !summary) {
      this.post({ type: 'notice', text: failed && failed.name === 'AbortError' ? 'Compacting stopped. The chat is unchanged.' : `Could not compact the chat, it is unchanged. ${failed ? failed.message.split('\n')[0] : 'The model returned nothing.'}` });
      return;
    }
    for (const x of this.messages) x.compacted = true;
    this.messages.push({ role: 'user', content: `Summary of our conversation so far (the older messages were compacted):\n\n${summary}`, display: summary, kind: 'summary' });
    this.messages.push({ role: 'assistant', content: 'Understood. I will continue from this summary.', kind: 'summary-ack' });
    this.save();
    this.pushHistory();
    this.post({ type: 'notice', text: `Compacted ${live.length} messages into a short summary. The model now reads the summary instead of the whole chat.` });
  }

  editorContext() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme === 'output') return null;
    const doc = editor.document;
    const r = this.root();
    const name = r && doc.uri.scheme === 'file' && !path.relative(r, doc.uri.fsPath).startsWith('..') ? path.relative(r, doc.uri.fsPath).replace(/\\/g, '/') : vscode.workspace.asRelativePath(doc.uri, false);
    const fence = doc.uri.scheme === 'file' ? `${path.extname(doc.fileName).slice(1) || doc.languageId} ${name}` : doc.languageId;
    const max = vscode.workspace.getConfiguration('glazecode').get('maxContextChars', 24000);
    const sel = editor.selection;
    if (!sel.isEmpty) {
      return {
        label: `${path.basename(doc.fileName)}:${sel.start.line + 1}-${sel.end.line + 1}`,
        text: `Selected code from ${name} (lines ${sel.start.line + 1}-${sel.end.line + 1}, ${doc.languageId}):\n\`\`\`${fence}\n${doc.getText(sel).slice(0, max)}\n\`\`\``,
      };
    }
    const full = doc.getText();
    const truncated = full.length > max;
    return {
      label: path.basename(doc.fileName),
      text: `Current file ${name} (${doc.languageId})${truncated ? `, first ${max} characters` : ''}:\n\`\`\`${fence}\n${full.slice(0, max)}\n\`\`\``,
    };
  }

  pushContext() {
    const ed = this.editorContext();
    this.post({
      type: 'context',
      editor: ed && ed.label,
      includeEditor: this.includeEditor,
      attachments: this.attachments.map((a) => a.label),
      rules: files.projectRules(this.root()).from,
    });
  }

  /** /rules: open the project's rules for the AI, made from a short template the first time. */
  async editRules() {
    const root = this.root();
    if (!root) { this.post({ type: 'notice', text: 'Open a project folder first: the rules belong to a project.' }); return; }
    const have = files.projectRules(root).from;
    const rel = have.length ? have[0] : '.glazecode/rules.md';
    const full = files.safeJoin(root, rel);
    if (!fsp.existsSync(full)) { fsp.mkdirSync(path.dirname(full), { recursive: true }); fsp.writeFileSync(full, files.RULES_TEMPLATE); }
    await vscode.window.showTextDocument(vscode.Uri.file(full), { preview: false });
    this.pushContext();
  }

  async onMessage(m) {
    switch (m.type) {
      case 'ready':
        this.pushModel();
        this.pushModes();
        if (this.pendingPrefill) { this.post({ type: 'prefill', text: this.pendingPrefill }); this.pendingPrefill = null; }
        this.pushContext();
        this.pushProject();
        this.pushHistory();
        this.pushRecent();
        this.pushUpdate();
        break;
      case 'update': return vscode.commands.executeCommand('glazecode.installUpdate');
      case 'updateNotes': return vscode.commands.executeCommand('glazecode.openReleaseNotes');
      case 'updateLater': this.updateLater = m.version; return this.pushUpdate();
      case 'chats': return this.showChats();
      case 'openChat': return this.openChat(m.id);
      case 'send': return this.send(m.text);
      case 'models': return this.pushModels();
      case 'useModel': return connections.use(this.context.globalState, m.baseUrl, m.model);
      case 'setMode': return this.setMode(String(m.id || ''));
      case 'manageAgents': return vscode.commands.executeCommand('glazecode.manageAgents');
      case 'connectMore': return vscode.commands.executeCommand('glazecode.setupAI');
      case 'compact': return this.compact(String(m.focus || ''));
      case 'stop': if (this.busy) this.busy.abort(); break;
      case 'continue': return this.resumePlanAfter(() => this.continueAnswer(0));
      case 'retry': return this.resumePlanAfter(() => this.retry());
      case 'repair': return this.repairAgain();
      case 'planContinue': return this.continuePlan();
      case 'planStop': return this.stopPlan();
      case 'clear': this.clear(); break;
      case 'toggleEditor': this.includeEditor = !!m.value; this.pushContext(); break;
      case 'attach': return this.attach();
      case 'removeAttachment': this.attachments.splice(m.index, 1); this.pushContext(); break;
      case 'rules': return this.editRules();
      case 'mentionQuery': {
        const root = this.root();
        const now = Date.now();
        if (!this.mentionCache || this.mentionCache.root !== root || now - this.mentionCache.at > 5000) this.mentionCache = { root, at: now, list: root ? files.listProject(root, 4000) : [] };
        this.post({ type: 'mentionList', seq: m.seq, items: files.mentionMatches(this.mentionCache.list, m.q, 12) });
        break;
      }
      case 'cmdRun': if (this.pendingCommands && this.pendingCommands.id === m.id) return this.runCommand(this.pendingCommands, !!m.all); break;
      case 'cmdSkip': if (this.pendingCommands && this.pendingCommands.id === m.id) this.skipCommand(this.pendingCommands, !!m.rest); break;
      case 'cmdAlways': {
        const p = this.pendingCommands;
        if (!p || p.id !== m.id) break;
        await vscode.workspace.getConfiguration('glazecode').update('agent.commands', 'auto', vscode.ConfigurationTarget.Global);
        this.post({ type: 'notice', text: 'Commands now run without asking. Ones marked careful (deleting folders, force-pushing and similar) still wait for your click. To be asked again: Settings, Glazecode › Agent: Commands.' });
        p.items.forEach((it) => { if (!it.risky) it.auto = true; });
        return this.runCommand(p, true);
      }
      case 'cmdStop': if (this.pendingCommands && this.pendingCommands.id === m.id && this.pendingCommands.running) this.pendingCommands.running.stop(); break;
      case 'copy': await vscode.env.clipboard.writeText(m.code); break;
      case 'insert': return this.insert(m.code);
      case 'apply': return inlineEdit.applyToActiveFile(m.code);
      case 'configure': return vscode.commands.executeCommand(providers.config().chatModel ? 'glazecode.configureModel' : 'glazecode.setupAI');
      case 'file': return this.fileAction(m);
      case 'undoAll': return this.undoAll(m.runId);
      case 'preview': return this.openPreview(m.runId);
      case 'run': return this.runProgram(m.runId);
      case 'projects': return this.pushProject();
      case 'pickFolder': return this.pickFolder();
      case 'openProject': return this.openProject(String(m.root || ''));
      case 'scratch': return this.startFromScratch();
      case 'openFolder': return m.root && vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(m.root), { forceNewWindow: false });
      case 'reveal': return m.root && vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(m.root));
      case 'setKey':
        if (await vscode.commands.executeCommand('glazecode.setApiKey')) this.post({ type: 'notice', text: ['chatgpt', 'copilot'].includes(providers.config().apiType) ? 'Signed in. Send your message again.' : 'API key saved. Send your message again.' });
        break;
      case 'openLog': return vscode.commands.executeCommand('glazecode.openLog');
    }
  }

  root() {
    const ws = vscode.workspace.workspaceFolders;
    if (ws && ws.length) return ws[0].uri.fsPath;
    if (this.projectRoot) return this.projectRoot;
    // After a restart: a file open from a Glazecode project means we're working in that project.
    if (this.noInfer) return null;
    const cands = [...vscode.window.visibleTextEditors.map((e) => e.document.uri), ...this.attachments.map((a) => a.uri)]
      .filter((u) => u.scheme === 'file').map((u) => u.fsPath);
    for (const fp of cands) {
      const rel = path.relative(PROJECTS, fp);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && rel.includes(path.sep)) {
        const dir = path.join(PROJECTS, rel.split(path.sep)[0]);
        if (fsp.existsSync(dir)) { this.projectRoot = dir; return dir; }
      }
    }
    return null;
  }

  /** Project folder for chat-made files: the open folder, else a new one in Documents\Glazecode Projects. */
  ensureRoot(prompt) {
    const r = this.root();
    if (r) return r;
    const base = path.join(os.homedir(), 'Documents', 'Glazecode Projects');
    const slug = files.slugFromPrompt(prompt);
    let dir = path.join(base, slug);
    for (let i = 2; fsp.existsSync(dir); i++) dir = path.join(base, `${slug}-${i}`);
    fsp.mkdirSync(dir, { recursive: true });
    this.projectRoot = dir;
    this.rememberProject(dir);
    this.pushProject();
    this.post({ type: 'project', root: dir });
    return dir;
  }

  /** The user said it isn't a website, or the model did when it read the request (see makeWebsitePlan). */
  notWebsite(text) { return planner.noWebsite(text) || this.notWeb === text; }

  /** Building or changing a website? Then the design rules come along (they cost tokens, so not for other work). */
  websiteWork(snap) {
    if (this.plan && this.plan.web) return true;
    if ((this.plan && this.plan.lang) || this.notWebsite(this.lastUserText())) return false;
    if (planner.isWebsite(this.lastUserText())) return true;
    return !!snap && snap.list.some((f) => /(^|\/)index\.html$/i.test(f)) && !langs.fromFiles(snap.list);
  }

  /**
   * The language a program is written in, when it isn't a website: what the project's files already are, else what
   * the request names, else Python (or Node) for a script, bot or tool. null for web work.
   */
  langFor(root, text = this.lastUserText()) {
    if (this.plan && this.plan.lang) return langs.byId(this.plan.lang);
    const list = root ? files.listProject(root, 300) : [];
    const onDisk = langs.fromFiles(list);
    if (onDisk) return onDisk;
    const named = langs.fromText(text);
    if (named) return named;
    if (!this.notWebsite(text) && (list.length >= 3 || planner.isWebsite(text) || !langs.program(text))) return null;
    return langs.tool(langs.byId('python')) || !langs.tool(langs.byId('node')) ? langs.byId('python') : langs.byId('node');
  }

  /** Compilers and the programs Glazecode built only run in a trusted folder, and only while autoRun is on. */
  mayRun() {
    return vscode.workspace.isTrusted && vscode.workspace.getConfiguration('glazecode').get('agent.autoRun', true);
  }

  canRun() {
    return vscode.workspace.isTrusted && vscode.workspace.getConfiguration('glazecode').get('agent.autoRun', true) && !!devserver.npmAvailable();
  }

  async autoPreview(run, rel, opts = {}) {
    if (!run.root || !vscode.workspace.getConfiguration('glazecode').get('agent.autoPreview', true)) return;
    if (opts.final && this.canRun()) {
      const add = devserver.missingReactFiles(run.root);
      if (add) {
        for (const [rel, content] of Object.entries(add)) fsp.writeFileSync(path.join(run.root, rel), content);
        this.post({ type: 'notice', text: `Added ${Object.keys(add).join(' and ')} so this React app can run (the AI left ${Object.keys(add).length === 1 ? 'it' : 'them'} out).` });
      }
    }
    const npmProject = devserver.hasDevScript(run.root) || /```\w*[ \t:]+package\.json/.test(run.text);
    if (npmProject) {
      if (!opts.final || !devserver.hasDevScript(run.root) || !this.canRun()) return;
      const changedPkg = [...run.files.keys()].includes('package.json');
      this.post({ type: 'devStatus', runId: run.id, text: changedPkg || !fsp.existsSync(path.join(run.root, 'node_modules')) ? 'installing packages (npm install)…' : 'starting dev server…' });
      try {
        const url = await devserver.ensure(run.root, { install: changedPkg });
        this.post({ type: 'devStatus', runId: run.id, text: `running at ${url}`, ok: true });
        await preview.showUrl(url, this.context, run.root);
      } catch (e) {
        run.devError = e.message;
        this.post({ type: 'devStatus', runId: run.id, text: e.message.split('\n')[0], error: true });
      }
      return;
    }
    const html = rel || (fsp.existsSync(path.join(run.root, 'index.html')) ? 'index.html' : null);
    if (!html) return;
    if (preview.isShowing() && !preview.isDev() && preview.servedRoot() === run.root) return preview.refresh();
    await preview.show(vscode.Uri.file(files.safeJoin(run.root, html)), this.context, run.root);
  }

  /** The Run button: prepare and start the program in its own terminal tab. If it crashes, "Fix it" sends the crash to the model. */
  async runProgram(runId, args = []) {
    const run = this.runs.get(runId);
    const root = (run && run.root) || this.root();
    if (!root) return;
    const lang = this.langFor(root);
    if (!lang || !lang.run) return runId ? this.openPreview(runId) : this.post({ type: 'notice', text: lang ? `Glazecode can't run ${lang.name} projects itself: ${lang.rules[lang.rules.length - 1]}` : 'There is no program here to run yet. For a website, open the preview instead.' });
    const status = (text, extra = {}) => this.post({ type: 'devStatus', runId, key: 'run', text, ...extra });
    if (!this.mayRun()) return status('trust this folder (and keep glazecode.agent.autoRun on) to run programs', { error: true });
    const tool = langs.tool(lang);
    if (!tool) return status(`${lang.name} isn't installed on this PC: ${lang.install}`, { error: true });
    const ctx = { root, tool, files: langs.sources(files.listProject(root, 300)) };
    const cmd = lang.run(ctx) && runner.withArgs(lang.run(ctx), args);
    if (!cmd) return status(`couldn't find where the program starts (${lang.rules[0].split(':')[0]})`, { error: true });
    for (const x of await langs.fixProject(root, lang, ctx.files.concat(files.listProject(root, 300).filter((f) => f === 'requirements.txt')))) {
      stats.count(`autofix.${x.kind}`);
      this.post({ type: 'notice', text: `Fixed without the AI: ${x.rel} ${x.what}.` });
    }
    stats.count(`run.${lang.id}`);
    status(`running ${langs.show(cmd.map((a) => (path.isAbsolute(a) ? path.relative(root, a) : a)))}… (type in the Run tab when it asks for input)`);
    const done = (r) => {
      if (r.stopped) return status('stopped', { ok: true });
      if (!r.code) return status(`the program finished without errors${r.args ? ` (with ${r.args.join(' ')})` : ''}`, { ok: true });
      // a command-line program started without what it needs prints how to use it: that is not a crash
      const usage = r.last && langs.usage(r.output);
      if (usage) return status(`it wants arguments: ${usage}. Type them in the Run tab and press Enter.`, { ok: true });
      const built = r.last ? [] : lang.parse(r.output, root).slice(0, 10);
      const errs = r.last ? [langs.crash(r.output, root, lang)] : built.length ? built : [`${langs.show(r.failedStep)} failed:\n${langs.tailLines(r.output, 20)}`];
      if (r.args) errs[0] = `Run with the arguments ${r.args.join(' ')}:\n${errs[0]}`;
      this.crashed = { root, errs };
      stats.count(`run.${lang.id}.crashed`);
      status(r.last ? `the program stopped with an error (exit code ${r.code})` : 'it could not be built or prepared', { error: true });
      this.post({ type: 'runFailed', runId, text: errs[0].split('\n').filter((l) => !/^Run with the arguments/.test(l))[0] || errs[0] });
    };
    done(await runner.run(root, [...(lang.prepare ? lang.prepare(ctx) : []), cmd], { env: lang.env, onUrl: (u) => preview.showUrl(u, this.context, root), onRerun: done }));
  }

  openPreview(runId) {
    const run = this.runs.get(runId) || { root: this.root(), files: new Map(), text: '', id: runId };
    if (!run.root) return;
    return this.autoPreview(run, null, { final: true });
  }

  /** Persist the chat (and a still-streaming partial answer) so it survives a closed window. */
  save(partial) {
    let msgs = this.messages.slice(-60);
    if (partial) msgs = [...msgs, { role: 'assistant', content: partial, interrupted: true }];
    while (msgs.length > 2 && JSON.stringify(msgs).length > 2e6) msgs = msgs.slice(2);
    this.context.globalState.update(SAVE_KEY, { id: this.chatId, messages: msgs, projectRoot: this.projectRoot, plan: this.plan });
    // History copy: right away, except while a reply streams in (then at most every few seconds).
    clearTimeout(this.histTimer);
    const snap = { id: this.chatId, messages: msgs, projectRoot: this.projectRoot, plan: this.plan };
    const put = () => chats.put(this.context.globalState, snap).then(() => this.pushRecent());
    if (partial) this.histTimer = setTimeout(put, 1500); else put();
  }

  async fileAction({ act, runId, path: rel }) {
    const run = this.runs.get(runId);
    const root = (run && run.root) || this.root();
    if (!root || !rel) return;
    const full = files.safeJoin(root, rel);
    if (act === 'open') return vscode.window.showTextDocument(vscode.Uri.file(full), { preview: false });
    if (act === 'diff') return agent.showDiff(full, rel);
    if (act === 'keep') { agent.keep(full); this.post({ type: 'fileState', runId, path: rel, status: 'kept' }); return; }
    if (act === 'undo' && await agent.undo(full)) { this.post({ type: 'fileState', runId, path: rel, status: 'undone' }); preview.refresh(); }
  }

  async undoAll(runId) {
    const run = this.runs.get(runId);
    if (!run) return;
    // moves and deletes first, newest first, so the written files are back where they were before they are undone
    for (const undo of (run.ops || []).reverse()) { try { await undo(); } catch (e) { this.post({ type: 'notice', text: `Could not undo: ${e.message}` }); } }
    run.ops = [];
    for (const st of run.files.values()) {
      if (await agent.undo(st.full)) this.post({ type: 'fileState', runId, path: st.rel, status: 'undone' });
    }
    preview.refresh();
  }

  /** How many READ/SEARCH rounds have run since the user's last message (they stop at 4). */
  lookupsInARow() {
    let n = 0;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.kind === 'lookup') n++;
      else if (m.role === 'user') break;
    }
    return n;
  }

  /**
   * Moves, renames, deletes and new folders from the answer's ```files block, inside the project only.
   * Nothing is overwritten; what is deleted is kept in memory (and in the trash) so undo all brings it back.
   */
  async applyFileOps(run, ops) {
    if (!ops.length) return [];
    const root = run.root;
    const uri = (rel) => vscode.Uri.file(files.safeJoin(root, rel));
    const done = [];
    const notes = [];
    run.ops = run.ops || [];
    const snapshot = (full, rel, out) => {
      const st = fsp.statSync(full);
      if (st.isDirectory()) { for (const n of fsp.readdirSync(full)) snapshot(path.join(full, n), `${rel}/${n}`, out); return; }
      if (out.length > 500 || st.size > 20e6) throw new Error('too big to keep a copy for undo');
      out.push({ rel, data: fsp.readFileSync(full) });
    };
    for (const o of ops) {
      try {
        if (o.op === 'move') {
          const from = files.safeJoin(root, o.from);
          const to = files.safeJoin(root, o.to);
          if (!fsp.existsSync(from)) { notes.push(`${o.from} is not there`); continue; }
          if (fsp.existsSync(to)) { notes.push(`${o.to} already exists, so ${o.from} stayed`); continue; }
          fsp.mkdirSync(path.dirname(to), { recursive: true });
          await vscode.workspace.fs.rename(uri(o.from), uri(o.to), { overwrite: false });
          run.ops.push(() => vscode.workspace.fs.rename(uri(o.to), uri(o.from), { overwrite: false }));
          done.push(`moved ${o.from} to ${o.to}`);
        } else if (o.op === 'delete') {
          const full = files.safeJoin(root, o.path);
          if (path.resolve(full) === path.resolve(root)) { notes.push('the project folder itself is never deleted'); continue; }
          if (!fsp.existsSync(full)) continue;
          const copy = [];
          snapshot(full, o.path, copy);
          for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) if (t.input instanceof vscode.TabInputText && (t.input.uri.fsPath === full || t.input.uri.fsPath.startsWith(full + path.sep))) await vscode.window.tabGroups.close(t, true);
          await vscode.workspace.fs.delete(uri(o.path), { recursive: true, useTrash: true });
          run.ops.push(async () => { for (const f of copy) { const p = files.safeJoin(root, f.rel); fsp.mkdirSync(path.dirname(p), { recursive: true }); if (!fsp.existsSync(p)) fsp.writeFileSync(p, f.data); } });
          done.push(`deleted ${o.path}`);
        } else if (o.op === 'mkdir') {
          const full = files.safeJoin(root, o.path);
          if (fsp.existsSync(full)) continue;
          fsp.mkdirSync(full, { recursive: true });
          run.ops.push(async () => { try { fsp.rmdirSync(full); } catch { /* not empty anymore: keep it */ } });
          done.push(`created the folder ${o.path}`);
        }
      } catch (e) { notes.push(`${o.op} ${o.path || o.from}: ${e.message}`); }
    }
    if (done.length || notes.length) this.post({ type: 'notice', text: `${done.length ? `Files: ${done.join('; ')}.` : ''}${notes.length ? ` Left alone: ${notes.join('; ')}.` : ''}`.trim() });
    return done;
  }

  async attach() {
    const files = await vscode.workspace.findFiles('**/*', '{**/node_modules/**,**/.git/**,**/dist/**,**/out/**}', 3000);
    const pick = await vscode.window.showQuickPick(
      files.map((u) => ({ label: path.basename(u.fsPath), description: vscode.workspace.asRelativePath(u, false), uri: u })),
      { canPickMany: true, title: 'Attach files to the chat', matchOnDescription: true },
    );
    if (!pick) return;
    for (const p of pick) if (!this.attachments.some((a) => a.uri.toString() === p.uri.toString())) this.attachments.push({ label: p.label, uri: p.uri });
    this.pushContext();
  }

  async insert(code) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { vscode.window.showWarningMessage('Open a file to insert the code into.'); return; }
    await editor.edit((b) => b.replace(editor.selection, code));
  }

  async send(text, opts = {}) {
    if (this.busy || !text.trim()) return;
    this.dropCommands();
    const cmd = text.trim().match(/^\/(compact|clear|new|ask|agent|team|run|rules)\b\s*([\s\S]*)$/i);
    if (cmd) {
      const name = cmd[1].toLowerCase();
      if (name === 'compact') return this.compact(cmd[2].trim());
      if (name === 'run') return this.runProgram(null, runner.words(cmd[2].trim()));
      if (name === 'rules') return this.editRules();
      if (name === 'clear' || name === 'new') return this.clear();
      return this.setMode(name);
    }
    const ext = text.trim().match(/^\/([a-z][a-z0-9-]{1,30})\b\s*([\s\S]*)$/);
    if (ext && extapi.command(ext[1])) return this.runExtensionCommand(extapi.command(ext[1]), ext[2].trim());
    const c = providers.config();
    if (!c.chatModel) { this.post({ type: 'error', message: 'No model connected yet.', configure: true }); return; }
    const lang = this.currentMode().base === 'agent' ? this.langFor(this.root(), text) : null;
    this.toldMissing = this.toldMissing || new Set();
    if (lang && !lang.engine && (lang.tools || []).length && !langs.tool(lang) && !this.toldMissing.has(lang.id)) {
      this.toldMissing.add(lang.id);
      this.post({ type: 'notice', text: `${lang.name} isn't installed on this PC, so Glazecode can write the code but can't check or run it. Install it from ${lang.install} and restart Glazecode.` });
    }
    if (/\b(react|vite|vue|svelte|next\.?js)\b/i.test(text) && !devserver.npmAvailable() && !this.toldNoNode) {
      this.toldNoNode = true;
      this.post({ type: 'notice', text: 'Node.js isn\'t installed, so React will run from a CDN without a build step. Install Node.js LTS from nodejs.org and restart Glazecode to get real Vite projects.' });
    }

    const max = vscode.workspace.getConfiguration('glazecode').get('maxContextChars', 24000);
    const parts = [];
    const labels = [];
    const ed = this.includeEditor && this.editorContext();
    if (ed) { parts.push(ed.text); labels.push(ed.label); }
    for (const a of this.attachments) {
      try {
        const bytes = await vscode.workspace.fs.readFile(a.uri);
        const body = Buffer.from(bytes).toString('utf8').slice(0, max);
        parts.push(`File ${vscode.workspace.asRelativePath(a.uri, false)}:\n\`\`\`\n${body}\n\`\`\``);
        labels.push(a.label);
      } catch { /* unreadable file: skip */ }
    }
    const mroot = this.root();
    const mlist = mroot && /@/.test(text) ? files.listProject(mroot, 4000) : [];
    const named = files.mentions(text, mlist);
    if (named.length) {
      const room = Math.max(4000, max - parts.reduce((n, p) => n + p.length, 0));
      parts.push(files.mentionText(mroot, named, mlist, room));
      for (const it of named) labels.push(`@${it.rel}${it.folder ? '/' : ''}`);
    }
    this.contextFiles = [...(ed && vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri.scheme === 'file' ? [vscode.window.activeTextEditor.document.uri.fsPath] : []), ...this.attachments.map((a) => a.uri.fsPath), ...named.filter((n) => !n.folder).map((n) => path.join(mroot, n.rel))];
    this.attachments = [];
    const content = parts.length ? `<context>\n${parts.join('\n\n')}\n</context>\n\n${text}` : text;
    // A message that never got an answer is replaced, so user/assistant turns keep alternating.
    if (this.messages.length && this.messages[this.messages.length - 1].role === 'user') this.messages.pop();
    this.messages.push({ role: 'user', content, display: text, contextLabels: labels });
    this.post({ type: 'user', text, contextLabels: labels });
    this.pushContext();
    this.save();
    this.repairAttempt = 0;
    this.netRetries = 0;
    this.verifyToken++;
    this.turn++;
    if (this.plan && this.plan.state !== 'done') this.stopPlan(); // a new request replaces an unfinished plan
    const root = this.root();
    const mode = vscode.workspace.getConfiguration('glazecode').get('agent.stepByStep', 'auto');
    if (this.currentMode().team) {
      await this.makePlan(text);
      await this.advancePlan();
      return this.teamReview(text);
    }
    if (this.currentMode().base === 'agent' && planner.needsPlan(text, { mode, projectFiles: root ? files.listProject(root, 20).length : 0 })) {
      await this.makePlan(text);
      return this.advancePlan();
    }
    this.plan = null;
    await this.answer(0);
  }

  // ---------- step-by-step mode ----------

  /** Ask the model for a short plan, then build it one step at a time. */
  async makePlan(goal) {
    const lang = this.langFor(this.root(), goal);
    if (planner.isWebsite(goal) && !lang && !this.currentMode().team) return this.makeWebsitePlan(goal);
    this.plan = { goal, steps: [], index: -1, state: 'planning', lang: lang && lang.id };
    this.post({ type: 'planStart' });
    const ctl = new AbortController();
    this.busy = ctl;
    let text = '';
    let failed = null;
    const env = lang ? langs.planNote(lang) : this.canRun()
      ? 'The project will use Vite + React with npm (Glazecode runs npm install and the dev server itself).'
      : 'npm is not available: plain HTML/CSS/JS files that open directly in a browser (React from a CDN only if asked).';
    try {
      const target = this.currentMode().team ? await this.teamTarget('planner') : {};
      if (target.who) this.post({ type: 'planBy', who: `planner · ${target.model || providers.config().chatModel}` });
      for await (const d of providers.streamChat({
        model: target.model,
        server: target.server,
        system: `${planner.PLANNER_PROMPT}\n${env}${files.rulesPrompt(this.root())}`,
        messages: [{ role: 'user', content: goal }],
        purpose: 'plan',
        signal: ctl.signal,
      })) {
        text += d;
        this.post({ type: 'planDelta', text: stripThink(text) });
      }
    } catch (e) { failed = e; }
    this.busy = null;
    const steps = planner.parsePlan(stripThink(text));
    if (failed && failed.name === 'AbortError') {
      this.plan = null;
      this.lastOutcome = 'stopped';
      this.post({ type: 'planCancel' });
      this.save();
      return;
    }
    if (steps.length < 2) {
      this.plan = null;
      this.post({ type: 'planCancel', note: failed ? `Couldn't make a plan (${failed.message.split('\n')[0]}), building it in one go.` : 'Small enough to build in one go.' });
      return this.answer(0);
    }
    this.plan = { goal, steps: steps.map((t) => ({ text: t, status: 'todo' })), index: 0, state: 'running', lang: lang && lang.id };
    this.messages.push({ role: 'assistant', content: `Plan:\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`, kind: 'plan' });
    this.save();
    this.postPlan();
    await this.runStep(0);
  }

  /** A new website: the model writes a short design brief, then we lay out the steps (see website.js). */
  async makeWebsitePlan(goal) {
    this.plan = { goal, web: true, steps: [], index: -1, state: 'planning' };
    this.post({ type: 'planStart' });
    const ctl = new AbortController();
    this.busy = ctl;
    const sug = { ...website.briefPrompt(Math.random, website.language(goal)), goal };
    let text = '';
    let failed = null;
    try {
      for await (const d of providers.streamChat({ system: sug.prompt, messages: [{ role: 'user', content: goal }], purpose: 'design brief', maxTokens: 500, signal: ctl.signal })) {
        text += d;
        this.post({ type: 'planDelta', text: stripThink(text) });
      }
    } catch (e) { failed = e; }
    this.busy = null;
    if (failed && failed.name === 'AbortError') {
      this.plan = null;
      this.lastOutcome = 'stopped';
      this.post({ type: 'planCancel' });
      this.save();
      return;
    }
    // the words looked like a website, but the model that read the whole request says it isn't one: plan a program instead
    if (!failed && website.refused(stripThink(text))) {
      this.notWeb = goal;
      this.plan = null;
      const lang = this.langFor(this.root(), goal);
      this.post({ type: 'planCancel', note: `This isn't a website, so Glazecode builds it as a program${lang ? ` in ${lang.name}` : ''}.` });
      return this.makePlan(goal);
    }
    // Even without a usable brief (server error, odd reply) the site gets a look: parseBrief fills the gaps.
    // the next site shouldn't look like the last ones
    const looks = [this.context.globalState.get(LOOKS_KEY)].flat().filter((x) => typeof x === 'string');
    website.useHistory(looks);
    const brief = website.parseBrief(stripThink(text), sug);
    stats.count('website.started');
    stats.count(`website.kind.${brief.kind}`);
    stats.count(`website.model.${stats.sizeOf(providers.config().chatModel)}`);
    // small models often start with "Welcome to …" or "Your health, our priority": then a few options, the first good one
    if (!brief.headline && !failed) {
      let options = '';
      try {
        for await (const d of providers.streamChat({ system: website.headlinePrompt(brief, goal), messages: [{ role: 'user', content: goal }], purpose: 'headline', maxTokens: 120 })) options += d;
      } catch { /* the hero step writes its own then */ }
      brief.headline = website.pickHeadline(stripThink(options));
    }
    const list = website.steps(brief);
    this.context.globalState.update(LOOKS_KEY, [...website.historyOf(brief, list), ...looks].slice(0, 24));
    const vite = this.canRun();
    {
      const root = this.ensureRoot(goal);
      const title = (brief.name || brief.business.split(/[,.(–-]/)[0] || path.basename(root)).trim().slice(0, 60);
      for (const [rel, content] of Object.entries(website.scaffold(brief, { title, vite, lang: website.LANG_CODE[website.language(goal)] || 'en' }))) {
        const full = path.join(root, rel);
        fsp.mkdirSync(path.dirname(full), { recursive: true });
        try { fsp.writeFileSync(full, content, { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
      this.rememberGood(root);
    }
    this.plan = { goal, web: true, vite, brief, tones: website.tones(list), steps: list.map((s) => ({ text: s.title, kind: s.kind, variant: s.variant, status: 'todo' })), index: 0, state: 'running' };
    this.messages.push({ role: 'assistant', content: `Design brief:\n${website.briefText(brief)}\n\nPlan:\n${list.map((s, i) => `${i + 1}. ${s.title}`).join('\n')}`, kind: 'plan' });
    this.post({ type: 'notice', text: `Design: ${brief.mood ? `${brief.mood} · ` : ''}${brief.fonts.head} + ${brief.fonts.body} · ${brief.colours.primary} on ${brief.colours.background}${failed ? ' (the brief failed, so Glazecode picked a look)' : ''}`, design: { name: brief.name || '', colours: brief.colours, sections: list.slice(2, -1).map((s) => s.title) } });
    this.save();
    this.postPlan();
    await this.runStep(0);
  }

  async runStep(i) {
    const p = this.plan;
    const texts = p.steps.map((s) => s.text);
    this.redoStep = false;
    p.index = i;
    p.state = 'running';
    p.steps[i].status = 'active';
    this.postPlan();
    const display = planner.stepLabel(texts, i);
    if (this.messages.length && this.messages[this.messages.length - 1].role === 'user') this.messages.pop();
    const again = p.steps[i].redone ? 'Your last try at this step broke the code and could not be repaired, so it was undone. Write it again from the start, simply and carefully: complete files, each in one code block labelled with its path.\n\n' : '';
    this.messages.push({ role: 'user', content: again + (p.brief
      ? website.stepPrompt(p.goal, p.brief, p.steps.map((s) => ({ title: s.text, kind: s.kind, variant: s.variant })), i, { vite: p.vite })
      : planner.stepPrompt(p.goal, texts, i)), display, kind: 'step' });
    this.post({ type: 'user', text: display, kind: 'step' });
    this.save();
    this.repairAttempt = 0;
    this.netRetries = 0;
    this.verifyToken++;
    this.turn++;
    await this.answer(0);
  }

  /** After a step's answer: mark it done and start the next, or pause the plan if the step didn't finish. */
  async advancePlan() {
    while (this.plan && this.plan.state === 'running' && !this.busy) {
      const p = this.plan;
      const step = p.steps[p.index];
      if (!step) return;
      if (this.lastOutcome !== 'ok') {
        this.redoStep = false;
        p.state = 'paused';
        step.status = 'paused';
        this.postPlan();
        this.save();
        return;
      }
      if (this.redoStep) {
        this.redoStep = false;
        await this.runStep(p.index);
        continue;
      }
      step.status = 'done';
      if (p.index + 1 >= p.steps.length) {
        p.state = 'done';
        if (p.web) stats.count('website.finished');
        this.postPlan();
        this.save();
        return;
      }
      await this.runStep(p.index + 1);
    }
  }

  /** Continue / Try again on a paused step also picks the plan back up. */
  async resumePlanAfter(fn) {
    if (this.busy) return;
    if (this.plan && this.plan.state === 'paused') this.plan.state = 'running';
    await fn();
    return this.advancePlan();
  }

  /** "Continue plan": finish the current step (continue / redo it), then go on. */
  async continuePlan() {
    const p = this.plan;
    if (this.busy || !p || p.state === 'done' || !p.steps.length) return;
    p.state = 'running';
    const last = this.messages[this.messages.length - 1];
    if (last && last.role === 'assistant' && last.interrupted) await this.continueAnswer(0);
    else if (last && last.role === 'user') await this.retry();
    else if (p.steps[p.index].status !== 'done' && last && last.kind === 'plan') await this.runStep(p.index);
    else this.lastOutcome = 'ok';
    return this.advancePlan();
  }

  stopPlan() {
    if (!this.plan) return;
    if (this.plan.state !== 'done') {
      this.plan.state = 'stopped';
      for (const s of this.plan.steps) if (s.status === 'active' || s.status === 'paused') s.status = 'todo';
    }
    this.postPlan();
    this.save();
  }

  /** Continue an answer that was cut off (token limit, network drop, Stop, closed window). */
  async continueAnswer(round) {
    if (this.busy) return;
    this.netRetries = 0;
    const last = this.messages[this.messages.length - 1];
    if (!last || last.role !== 'assistant') return this.retry();
    last.interrupted = false;
    this.messages.push({ role: 'user', content: CONTINUE_PROMPT, display: 'continue', kind: 'continue' });
    this.post({ type: 'user', text: 'continue', kind: 'continue' });
    this.save();
    await this.answer(round);
  }

  /** Ask again for the last message, from scratch. Files already written stay and get rewritten. */
  async retry() {
    if (this.busy) return;
    this.netRetries = 0;
    while (this.messages.length && this.messages[this.messages.length - 1].role === 'assistant') this.messages.pop();
    if (!this.messages.length) return;
    this.post({ type: 'user', text: 'try again', kind: 'continue' });
    await this.answer(0);
  }

  async answer(round) {
    const c = providers.config();
    const cfg = vscode.workspace.getConfiguration('glazecode');
    const ctl = new AbortController();
    this.busy = ctl;
    this.lastOutcome = 'running';
    const turn = this.turn;
    let reply = '';
    let requestId;
    let finish = null;
    let failed = null;
    let looped = false;
    let loopCheck = 0;
    let lastSave = Date.now();
    const started = Date.now();
    const runId = ++this.runSeq;
    const mode = this.currentMode();
    const ask = mode.base === 'ask';
    const target = mode.team ? await this.teamTarget(this.reviewing ? 'reviewer' : 'builder') : {};
    let usedModel = target.model || c.chatModel;
    // Ask mode never writes files, so its "run" does nothing.
    const run = ask ? { root: null, update() {}, finish: async () => [] } : new agent.AgentRun({
      getRoot: async () => this.ensureRoot(this.lastUserText()),
      peekRoot: () => this.root(),
      hints: this.hintFiles(),
      repair: (rel, code) => {
        if (!this.websiteWork(snap)) return code;
        const exists = (p) => !!run.root && fsp.existsSync(path.join(run.root, p));
        const building = this.plan && this.plan.web && this.plan.state === 'running' ? this.plan : null;
        let out = website.repairJsx(rel, code, exists, building ? building.tones : null);
        // the page keeps every part already built, even when the model rewrites App.jsx without one
        if (building && /(^|\/)src\/App\.jsx$/.test(rel.replace(/\\/g, '/'))) out = website.keepParts(out, building.steps.slice(0, building.index + 1).map((s) => s.kind), exists);
        return cfg.get('agent.creditLink', true) ? website.credit(rel, out) : out;
      },
      post: (msg) => {
        this.post({ ...msg, runId });
        if (msg.type === 'fileDone' && /\.html?$/i.test(msg.path)) this.autoPreview(run, msg.path);
      },
    });
    run.id = runId;
    this.runs.set(runId, run);
    const projectRoot = this.root();
    // A website step only needs the look, the page and the part before it; the rest is listed by name.
    const p = this.plan;
    let only = p && p.brief && p.state === 'running' && p.steps[p.index] ? website.stepFiles(p.steps.map((s) => ({ kind: s.kind })), p.index, p.vite) : null;
    // a repair sees the whole of every file its errors name, even ones outside this step
    const asked = this.messages[this.messages.length - 1];
    if (only && asked && asked.kind === 'repair') only = [...new Set([...only, ...hints.filesIn(asked.errors)])];
    // what the work is about: a big project shows the files that matter for it in full
    const step = p && p.state === 'running' && p.steps[p.index];
    const focus = [this.lastUserText(), step && step.text, asked && asked.kind === 'repair' ? (asked.errors || []).join('\n') : '', ...this.hintFiles().map((h) => h.rel)].filter(Boolean).join('\n');
    const snap = projectRoot ? files.projectSnapshot(projectRoot, cfg.get('maxContextChars', 24000), only, focus) : null;
    // a big project with an index: the code closest in meaning to the request comes along too
    let byMeaning = '';
    if (snap && snap.big && await semantic.available()) {
      this.updateIndex(projectRoot);
      try { byMeaning = semantic.excerpts(projectRoot, await semantic.search(projectRoot, focus, 10), cfg.get('maxContextChars', 24000) * 0.25, snap.text); } catch { /* the index server went away: the map and READ still work */ }
    }
    const projectInfo = snap
      ? `Project folder: ${path.basename(projectRoot)}${snap.list.length ? '' : ' (empty)'}${snap.list.includes('package.json') ? '' : ' (no package.json)'}.${snap.text ? `\nCurrent content of the project files on disk:\n${snap.text}` : ''}${snap.skipped.length ? `\nOther files (content not shown): ${snap.skipped.join(', ')}` : ''}${byMeaning ? `\nCode that matches the request by meaning (found with the project index):\n${byMeaning}` : ''}${snap.big ? '\nThis project is too big to show whole. When you need code that is not shown in full, first reply with ONLY lines "READ path/to/file", "READ path/to/file 120-200" (a part of a long file) or "SEARCH some text" (up to 8, nothing else); Glazecode answers with the files, parts and matching lines with their line numbers, and then you do the task. Never guess what an unseen file contains.' : ''}`
      : ask ? 'No project folder is open.' : 'No project folder is open yet; a new one is created for the files you write (no package.json).';
    const tongue = welcome.answerLanguage();
    const own = (tongue ? `\n\nWrite your answers in ${tongue} unless the user writes in another language.` : '') + (mode.agent && mode.agent.instructions ? `\n\nThe user's "${mode.agent.name}" agent adds these instructions:\n${mode.agent.instructions}` : '');
    this.post({ type: 'start', runId, who: target.who ? `${target.who} · ${usedModel}` : '' });
    try {
      for await (const d of providers.streamChat({
        model: target.model,
        server: target.server,
        system: `${cfg.get('systemPrompt') || DEFAULT_SYSTEM}\n\n${ask ? ASK_RULES : files.fileRules(this.canRun(), this.langFor(projectRoot))}${!ask && this.websiteWork(snap) ? `\n\n${files.designRules()}` : ''}${!ask && this.commandsOn() ? `\n${commands.RULE}` : ''}${own}${files.rulesPrompt(projectRoot)}\n\n${projectInfo}`,
        messages: this.apiMessages(),
        purpose: 'chat',
        signal: ctl.signal,
        onRequest: (e) => { requestId = e.id; },
        onFinish: (r) => { finish = r; },
        onModel: (id) => { usedModel = id; this.post({ type: 'answering', model: id, who: target.who ? `${target.who} · ${id}` : '' }); },
      })) {
        reply += d;
        // a small model can get stuck writing the same thing forever: stop it there
        if (reply.length - loopCheck > 300) {
          loopCheck = reply.length;
          const at = files.loopStart(reply);
          if (at >= 0) { looped = true; reply = reply.slice(0, at); ctl.abort(); break; }
        }
        this.post({ type: 'delta', text: d });
        run.update(reply);
        if (Date.now() - lastSave > 2000) { lastSave = Date.now(); this.save(reply); }
      }
    } catch (e) { if (!looped) failed = e; }
    this.busy = null;

    reply = stripThink(reply);
    if (looped) this.post({ type: 'notice', text: 'The model started repeating the same text over and over, so Glazecode stopped it there and cut the repeats. Ask again in other words, or pick a bigger model for this.' });
    const stopped = !!failed && failed.name === 'AbortError';
    // Server down or overloaded before anything arrived: wait and try again (10s, 30s, 60s).
    if (failed && !stopped && !reply && failed.retryable && this.netRetries < 3) {
      const wait = [10, 30, 60][this.netRetries++];
      const why = failed.status ? `The server answered HTTP ${failed.status}` : 'The server could not be reached';
      this.post({ type: 'retrying', text: `${why}. Trying again in ${wait}s (${this.netRetries}/3)… Press Stop to cancel.`, detail: failed.message });
      const pause = new AbortController();
      this.busy = pause;
      await new Promise((r) => { const t = setTimeout(r, wait * 1000); pause.signal.addEventListener('abort', () => { clearTimeout(t); r(); }); });
      this.busy = null;
      if (pause.signal.aborted) { this.lastOutcome = 'stopped'; this.post({ type: 'error', message: `Stopped retrying.\n\n${failed.message}`, retry: true }); return; }
      return this.answer(round);
    }
    if (reply) this.netRetries = 0;
    const dropped = !!failed && !stopped && !!reply && !providers.isAuthError(failed) && !(failed instanceof providers.NotConfiguredError);
    const cut = (!failed && !looped && finish === 'length') || dropped;
    const autoGo = cut && round < 3 && cfg.get('agent.autoContinue', true);
    const interrupted = !!reply && (!!failed || cut || looped);
    const changed = reply ? await run.finish(reply).catch(() => []) : [];
    if (reply) this.messages.push({ role: 'assistant', content: reply, interrupted });
    const ops = reply && !ask && !failed && !stopped && run.root ? await this.applyFileOps(run, files.fileOps(reply)) : [];
    this.save();
    this.post({ type: 'done', requestId, ms: Date.now() - started, model: usedModel, stopped, interrupted: interrupted && !autoGo, reason: dropped ? 'connection lost' : cut ? 'token limit' : stopped ? 'stopped' : failed ? 'connection lost' : '' });
    if (changed.length || ops.length) {
      const lang = this.langFor(run.root);
      this.post({ type: 'agentDone', runId, files: changed, ops: ops.length, root: run.root, inWorkspace: !!(vscode.workspace.workspaceFolders || []).length, run: lang && lang.run ? lang.name : '' });
    }

    if (failed && !stopped && !(dropped && autoGo)) {
      this.lastOutcome = 'failed';
      if (failed.plan) this.post({ type: 'error', message: failed.message, signIn: failed.name === 'SignInNeeded' ? failed.signInLabel || 'Sign in again' : '', retry: !!failed.retryable });
      else if (providers.isAuthError(failed)) this.post({ type: 'error', message: `Your server rejected the request (HTTP ${failed.status}): it needs a valid API key.\n\n${failed.message}`, setKey: true });
      else this.post({ type: 'error', message: failed.message, configure: failed instanceof providers.NotConfiguredError, retry: !reply && !(failed instanceof providers.NotConfiguredError) });
      return;
    }
    if (autoGo) {
      this.post({ type: 'notice', text: dropped ? `The connection to the model dropped (${failed.message.split('\n')[0]}), continuing where it stopped…` : 'The answer hit the model\'s token limit, continuing where it stopped…' });
      return this.continueAnswer(round + 1);
    }
    // the model asked to see more of a big project first (READ / SEARCH): answer, and let it go on
    if (!stopped && !interrupted && !changed.length && !ops.length && projectRoot && this.lookupsInARow() < 4) {
      const asks = files.lookups(reply);
      if (asks.length) {
        const found = files.lookUp(projectRoot, asks, Math.max(8000, cfg.get('maxContextChars', 24000) * 0.6));
        const display = `looked at ${found.names.join(', ')}`;
        this.messages.push({ role: 'user', content: `${found.text}\n\nThat is what you asked for. Now do the task (ask for more the same way only if you really need it).`, display, kind: 'lookup', errors: found.names });
        this.post({ type: 'user', text: display, kind: 'lookup', errors: found.names });
        this.save();
        return this.answer(round);
      }
    }
    this.lastOutcome = stopped ? 'stopped' : interrupted ? 'cut' : 'ok';
    if (stopped || !run.root) return;
    await this.autoPreview(run, null, { final: true });
    // In the middle of a plan, later steps still add missing pieces: check for errors after the last step.
    // A website's steps each finish a part of the page, so a broken part is fixed before the next one builds on it.
    const midPlan = this.plan && this.plan.state === 'running' && this.plan.index < this.plan.steps.length - 1 && !this.plan.web;
    if ((changed.length || this.repairAttempt) && !midPlan) await this.verify(run);
    // commands the answer asked to run (tests, a package, git): each one waits for the user's OK in the chat
    const wanted = !ask && !midPlan && this.commandsOn() ? commands.parse(reply) : [];
    if (wanted.length && turn === this.turn && !this.busy && this.commandsInARow() < 6) this.askCommands(run.root, wanted, round);
  }

  /** Brings the project's index up to date in the background, with its progress in the status bar. */
  updateIndex(root, { loud = false } = {}) {
    let bar = null;
    const name = path.basename(root);
    return semantic.update(root, (done, total) => {
      if (total < 25 && !loud) return;
      if (bar) bar.dispose();
      bar = vscode.window.setStatusBarMessage(`$(search) Indexing ${name}: ${done}/${total}`);
    }).then((r) => {
      if (bar) bar.dispose();
      if (r.embedded) vscode.window.setStatusBarMessage(`$(check) ${name} indexed: ${r.files} files`, 4000);
      return r;
    }, (e) => {
      if (bar) bar.dispose();
      if (loud) throw e;
      return null;
    });
  }

  /** Glazecode: Index This Project. */
  async indexProject() {
    const root = this.root();
    if (!root) { vscode.window.showInformationMessage('Open a project folder to index it.'); return; }
    const s = semantic.settings();
    if (!s.on) { vscode.window.showInformationMessage('The project index is turned off (glazecode.index.enabled).'); return; }
    if (!(await semantic.available())) {
      const st = semantic.status();
      const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\b/.test(s.baseUrl);
      const pick = await vscode.window.showWarningMessage(
        st.why === 'missing'
          ? `The embedding model ${s.model} isn't installed on ${s.baseUrl}. It turns code into vectors so Glazecode can find code by meaning; everything stays on this PC.`
          : `No embedding server answers at ${s.baseUrl}. Start Ollama (or set glazecode.index.baseUrl), then try again.`,
        ...(st.why === 'missing' && local && s.model === 'nomic-embed-text' ? ['Download it (274 MB)'] : []), 'Settings',
      );
      if (pick === 'Settings') vscode.commands.executeCommand('workbench.action.openSettings', 'glazecode.index');
      if (pick && pick.startsWith('Download')) {
        const t = vscode.window.createTerminal({ name: 'Ollama' });
        t.show();
        t.sendText(`ollama pull ${s.model}`);
      }
      return;
    }
    try {
      const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Indexing ${path.basename(root)}` }, () => this.updateIndex(root, { loud: true }));
      vscode.window.showInformationMessage(`${path.basename(root)} is indexed: ${r.files} files in ${r.chunks} pieces. Big projects now bring the code that matches a request by meaning into the chat.`);
    } catch (e) {
      vscode.window.showErrorMessage(`Indexing stopped: ${e.message}`);
    }
  }

  commandsOn() {
    return vscode.workspace.isTrusted && vscode.workspace.getConfiguration('glazecode').get('agent.commands', 'ask') !== 'off';
  }

  /** How many rounds of commands have run since the user's last message (they stop at 6). */
  commandsInARow() {
    let n = 0;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i].kind === 'commands') n++;
      else if (this.messages[i].role === 'user' && this.messages[i].kind !== 'lookup' && this.messages[i].kind !== 'repair') break;
    }
    return n;
  }

  askCommands(root, list, round) {
    const lang = this.langFor(root);
    const cfg = vscode.workspace.getConfiguration('glazecode');
    const allow = cfg.get('agent.allowedCommands', []);
    const auto = cfg.get('agent.commands', 'ask') === 'auto';
    const items = list.map((c) => (typeof c === 'string' ? { cmd: c, why: commands.describe(c) } : c)).map(({ cmd, why }) => {
      const risky = commands.risky(cmd);
      return { cmd, why, risky, auto: commands.allowed(cmd, allow) || (auto && !risky) };
    });
    const p = { id: ++this.cmdSeq, root, round, lang, env: null, items, results: [], running: null, all: false };
    this.pendingCommands = p;
    this.post({ type: 'commands', id: p.id, items, root: path.basename(root) });
    this.nextCommand(p);
  }

  /** Runs the next command when it may go by itself, or asks for it. */
  nextCommand(p) {
    if (this.pendingCommands !== p) return;
    const i = p.results.length;
    if (i >= p.items.length) return this.finishCommands(p);
    const it = p.items[i];
    const why = commands.pointless(it.cmd);
    if (why) {
      p.results.push({ cmd: it.cmd, skipped: true, why });
      this.post({ type: 'cmdEnd', id: p.id, index: i, skipped: true, note: why, text: `skipped ${it.cmd}` });
      return this.nextCommand(p);
    }
    if (it.auto || (p.all && !it.risky)) return this.runCommand(p);
    this.post({ type: 'cmdAsk', id: p.id, index: i });
  }

  async runCommand(p, all = false) {
    if (this.pendingCommands !== p || p.running) return;
    if (all) p.all = true;
    const i = p.results.length;
    const it = p.items[i];
    if (!it) return;
    this.post({ type: 'cmdStart', id: p.id, index: i });
    p.running = { stop: () => {} };
    if (!p.env) p.env = await langs.commandEnv(p.root, p.lang, (t) => this.post({ type: 'cmdData', id: p.id, index: i, text: t })).catch(() => ({}));
    if (this.pendingCommands !== p) return;
    let buf = '';
    let timer = null;
    const flush = () => { timer = null; if (buf) { this.post({ type: 'cmdData', id: p.id, index: i, text: buf }); buf = ''; } };
    p.running = commands.start(it.cmd, p.root, {
      env: p.env,
      onData: (t) => { buf += t; if (!timer) timer = setTimeout(flush, 120); },
    });
    const r = await p.running.done;
    p.running = null;
    clearTimeout(timer);
    flush();
    stats.count(`commands.${r.code === 0 ? 'ok' : 'failed'}`);
    if (this.pendingCommands !== p) return;
    p.results.push(r);
    this.post({ type: 'cmdEnd', id: p.id, index: i, code: r.code, ok: r.code === 0 && !r.stopped && !r.timedOut, text: commands.summary(r) });
    this.nextCommand(p);
  }

  skipCommand(p, rest = false) {
    if (this.pendingCommands !== p || p.running) return;
    do {
      const i = p.results.length;
      p.results.push({ cmd: p.items[i].cmd, skipped: true });
      this.post({ type: 'cmdEnd', id: p.id, index: i, skipped: true, text: `skipped ${p.items[i].cmd}` });
    } while (rest && p.results.length < p.items.length);
    this.nextCommand(p);
  }

  /** Every command ran or was skipped: what they printed goes back to the model, which carries on. */
  finishCommands(p) {
    this.pendingCommands = null;
    this.post({ type: 'cmdDone', id: p.id });
    if (!p.results.some((r) => !r.skipped)) return;
    const lines = p.results.map(commands.summary);
    const display = p.results.length === 1 ? lines[0] : `ran ${p.results.filter((r) => !r.skipped).length} of ${p.results.length} commands`;
    this.messages.push({ role: 'user', content: commands.report(p.results), display, kind: 'commands', errors: lines });
    this.post({ type: 'user', text: display, kind: 'commands', errors: lines });
    this.save();
    if (this.busy) return;
    this.repairAttempt = 0;
    return this.answer(p.round);
  }

  /** A new message replaces commands still waiting: one that is running stops. */
  dropCommands() {
    const p = this.pendingCommands;
    if (!p) return;
    this.pendingCommands = null;
    if (p.running) p.running.stop();
    this.post({ type: 'cmdDone', id: p.id, dropped: true });
  }

  hintFiles() {
    const root = this.root();
    if (!root) return [];
    return this.contextFiles.filter((fp) => !path.relative(root, fp).startsWith('..') && fsp.existsSync(fp)).map((fp) => ({
      rel: path.relative(root, fp).replace(/\\/g, '/'),
      lines: fsp.readFileSync(fp, 'utf8').split('\n').length,
    }));
  }

  /** Run the project and collect errors: editor diagnostics, dev server output, errors in the page. */
  async collectErrors(run) {
    const root = run.root;
    const since = Date.now();
    let load = null;
    if (preview.isShowing() && preview.servedRoot() === root) {
      preview.clearErrors();
      await preview.reload();
      load = await preview.waitLoaded(20000);
      await sleep(1200);
    } else {
      await sleep(1500);
    }
    const errs = [];
    if (run.devError) errs.push(`npm / dev server: ${run.devError}`);
    const uris = [...run.files.values()].map((s) => s.uri);
    const list = files.listProject(root, 300);
    for (const fp of list) if (langs.isCode(fp) && !files.LOCK.test(fp)) uris.push(vscode.Uri.file(path.join(root, fp)));
    const seen = new Set();
    for (const uri of uris) {
      if (seen.has(uri.fsPath)) continue;
      seen.add(uri.fsPath);
      for (const dg of vscode.languages.getDiagnostics(uri)) {
        if (dg.severity !== vscode.DiagnosticSeverity.Error) continue;
        const code = Number(dg.code && typeof dg.code === 'object' ? dg.code.value : dg.code);
        if ((dg.source === 'ts' || dg.source === 'js') && code >= 2000) continue; // only syntax errors, not type checks
        errs.push(`${path.relative(root, uri.fsPath).replace(/\\/g, '/')}:${dg.range.start.line + 1}:${dg.range.start.character + 1} ${dg.message}`);
      }
    }
    // a program in another language: what its compiler says (nothing runs, it only compiles)
    const lang = this.langFor(root);
    run.unchecked = null;
    if (lang) {
      const found = this.mayRun() ? await langs.checkProject(root, lang, list) : null;
      if (found) errs.push(...found);
      // nothing here could compile it: say so instead of "no errors"
      else run.unchecked = lang;
    }
    if (this.crashed && this.crashed.root === root) { errs.push(...this.crashed.errs); this.crashed = null; }
    errs.push(...preview.takeErrors().map((e) => `Browser console: ${e}`));
    errs.push(...devserver.errorsSince(root, since).map((e) => `Dev server: ${e}`));
    if (!errs.length && load === 'empty' && files.listProject(root, 150).some((x) => /\.(jsx|tsx|vue|svelte)$/.test(x))) {
      errs.push('The page loads but shows nothing (blank page): the app probably crashes or never renders.');
    }
    // a website step: also what a visitor would notice at once (a greeting as the headline, lorem ipsum)
    if (this.plan && this.plan.web) {
      const dir = run.root && path.join(run.root, 'src', 'components');
      const others = {};
      if (dir && fsp.existsSync(dir)) for (const n of fsp.readdirSync(dir)) if (/\.[jt]sx$/.test(n)) others[`src/components/${n}`] = fsp.readFileSync(path.join(dir, n), 'utf8');
      for (const st of run.files.values()) {
        if (!fsp.existsSync(st.full)) continue;
        const code = fsp.readFileSync(st.full, 'utf8');
        errs.push(...website.lint(st.rel, code), ...website.lintHeadings(st.rel, code, others));
      }
    }
    return [...new Set(errs)].slice(0, 12).map((e) => (e.length > 1500 ? e.slice(0, 1500) + '…' : e));
  }

  /** After the AI finishes: check the project, and if something is broken let the AI fix it (up to 3 times). */
  async verify(run) {
    if (!vscode.workspace.getConfiguration('glazecode').get('agent.autoRepair', true)) return;
    const token = ++this.verifyToken;
    const status = (text, extra = {}) => this.post({ type: 'devStatus', runId: run.id, key: 'check', text, ...extra });
    status('checking for errors…');
    let errs = await this.collectErrors(run);
    if (token !== this.verifyToken) return; // the user moved on
    for (const e of errs) stats.count(`error.${hints.kind(e)}`);
    if (!errs.length) {
      if (this.repairAttempt) stats.count(`repair-loop.fixed-after.${this.repairAttempt}`);
      const u = run.unchecked;
      const unchecked = u && (u.engine ? `${u.name} compiles the scripts itself: switch back to it to see if they build` : !this.mayRun() ? `not compiled: trust this folder to let Glazecode check ${u.name} code` : (u.tools || []).length ? `not compiled: ${u.name} isn't installed on this PC` : 'not compiled: Glazecode has no compiler for this language');
      status(this.repairAttempt ? `fixed: no errors left after ${this.repairAttempt} repair${this.repairAttempt === 1 ? '' : 's'}` : unchecked ? `written. ${unchecked}` : 'checked: no errors found', { ok: true });
      this.repairAttempt = 0;
      this.rememberGood(run.root);
      return;
    }
    // out of repairs: never leave the project broken. Back to the last version that ran, and in a plan the step once more.
    if (this.repairAttempt >= MAX_REPAIRS && !run.rolledBack) {
      const back = await this.rollBack(run.root);
      if (back.length) {
        run.rolledBack = true;
        this.repairAttempt = 0;
        stats.count('repair-loop.rolled-back');
        const p = this.plan;
        const step = p && p.state === 'running' && p.steps[p.index];
        const redo = !!step && !step.redone;
        if (redo) { step.redone = true; this.redoStep = true; }
        this.post({ type: 'notice', text: `Could not fix ${errs.length === 1 ? 'the error' : `the ${errs.length} errors`} in ${MAX_REPAIRS} tries, so ${back.join(', ')} ${back.length === 1 ? 'is' : 'are'} back to the last version that worked.${redo ? ' Writing this step again from the start.' : ''}` });
        if (redo) { status('rolled back to the last working version, trying the step again…', { error: true }); return; }
        const left = await this.collectErrors(run);
        if (!left.length) { status('rolled back to the last working version: no errors', { ok: true }); return; }
        errs = left;
      }
    }
    if (this.repairAttempt >= MAX_REPAIRS || run.rolledBack) {
      status(`still ${errs.length} error${errs.length === 1 ? '' : 's'} after ${MAX_REPAIRS} repair attempts`, { error: true });
      this.post({ type: 'repairFailed', runId: run.id, errors: errs });
      stats.count('repair-loop.gave-up');
      this.repairAttempt = 0;
      return;
    }
    // mistakes with only one right fix: fixed here, then checked again, before the model is asked
    const runLang = this.langFor(run.root);
    const fixedHere = [...autofix.fixProject(run.root), ...(runLang && (runLang.id !== 'python' || this.mayRun()) ? await langs.fixProject(run.root, runLang, files.listProject(run.root, 300)) : [])];
    if (fixedHere.length) {
      for (const x of fixedHere) stats.count(`autofix.${x.kind}`);
      this.post({ type: 'notice', text: `Fixed without the AI: ${fixedHere.map((x) => `${x.rel} ${x.what}`).join('; ')}.` });
      return this.verify(run);
    }
    if (!run.selfFixed && this.canRun() && devserver.missingReactFiles(run.root)) {
      run.selfFixed = true;
      stats.count('autofix.package-json');
      status('this React app has no package.json, adding one…', { error: true });
      await this.autoPreview(run, null, { final: true });
      return this.verify(run);
    }
    // the same errors as before the last repair: the model changed the wrong thing
    const sig = errs.join('\n');
    const same = this.repairAttempt > 0 && sig === this.lastRepairSig;
    this.lastRepairSig = sig;
    if (same) stats.count('repair-loop.same-errors');
    this.repairAttempt++;
    status(`found ${errs.length} error${errs.length === 1 ? '' : 's'}, repairing…`, { error: true });
    await this.repairWith(run.root, errs, { same });
  }

  /** Code files of the project and their text, as the editor has them (unsaved changes included). */
  codeFiles(root) {
    const map = new Map();
    const open = new Map((Array.isArray(vscode.workspace.textDocuments) ? vscode.workspace.textDocuments : []).map((d) => [path.normalize(d.uri.fsPath).toLowerCase(), d]));
    for (const rel of files.listProject(root, 150)) {
      if (!langs.isCode(rel) || files.LOCK.test(rel)) continue;
      const full = path.join(root, rel);
      const doc = open.get(path.normalize(full).toLowerCase());
      try { map.set(rel, doc ? doc.getText() : fsp.readFileSync(full, 'utf8')); } catch { /* gone meanwhile */ }
    }
    return map;
  }

  rememberGood(root) {
    if (root) this.goodFiles = { root, files: this.codeFiles(root) };
  }

  /** Every code file changed since the project last ran without errors goes back to that version; ones added since go to the trash. */
  async rollBack(root) {
    const good = this.goodFiles;
    if (!root || !good || good.root !== root) return [];
    const now = this.codeFiles(root);
    const back = [];
    for (const rel of new Set([...now.keys(), ...good.files.keys()])) {
      const then = good.files.get(rel);
      if (then === now.get(rel)) continue;
      const uri = vscode.Uri.file(path.join(root, rel));
      if (then === undefined) {
        for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) if (t.input instanceof vscode.TabInputText && t.input.uri.fsPath === uri.fsPath) await vscode.window.tabGroups.close(t, true);
        await vscode.workspace.fs.delete(uri, { useTrash: true });
      } else if (!now.has(rel)) {
        await vscode.workspace.fs.writeFile(uri, Buffer.from(then, 'utf8'));
      } else {
        const doc = await vscode.workspace.openTextDocument(uri);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(uri, new vscode.Range(0, 0, doc.lineCount, 0), then);
        await vscode.workspace.applyEdit(edit);
        await doc.save();
      }
      back.push(rel);
    }
    return back;
  }

  async repairWith(root, errs, { same = false } = {}) {
    const n = this.repairAttempt;
    const display = `auto-repair ${n}/${MAX_REPAIRS} · ${errs.length} error${errs.length === 1 ? '' : 's'}`;
    const content = `${same ? 'Your last change did not fix it: exactly the same errors came back, so the cause is somewhere else. Do not write the same file again; look at the file and line each error names.\n\n' : ''}Glazecode ran the project and found these errors:\n\n${hints.explain(errs, root)}\n\nThe current files are in the system message. Find the real cause and fix it. Reply with one short sentence, then the COMPLETE corrected files (only the ones that need changes), each in a code block labelled with its path. If a package is missing, add it to the project's package list (package.json, requirements.txt, Cargo.toml, go.mod, the .csproj).`;
    if (this.messages.length && this.messages[this.messages.length - 1].role === 'user') this.messages.pop();
    this.messages.push({ role: 'user', content, display, kind: 'repair', errors: errs });
    this.post({ type: 'user', text: display, kind: 'repair', errors: errs });
    this.save();
    await this.answer(0);
  }

  async repairAgain() {
    if (this.busy) return;
    const run = this.runs.get(this.runSeq) || { id: this.runSeq, root: this.root(), files: new Map(), text: '' };
    if (!run.root) return;
    this.repairAttempt = 0;
    await this.verify(run);
  }

  lastUserText() {
    for (let i = this.messages.length - 1; i >= 0; i--) if (this.messages[i].role === 'user' && !this.messages[i].kind) return this.messages[i].display || this.messages[i].content;
    return 'my project';
  }

  html(webview, media) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'chat.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'chat.js'));
    return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:; font-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
</head><body>
<div id="app"></div>
<script nonce="${nonce}" src="${js}"></script>
</body></html>`;
  }
}

module.exports = { ChatViewProvider };
