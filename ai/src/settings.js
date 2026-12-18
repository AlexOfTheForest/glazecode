// Glazecode's own settings page: the glazecode.* settings grouped and explained, with toggles and sliders.
// Everything is written to the normal VS Code settings (settings.json), so nothing is hidden.
const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const providers = require('./providers');
const chatgpt = require('./chatgpt');
const copilot = require('./copilot');
const chats = require('./chats');
const localai = require('./localai');
const connections = require('./connections');
const openrouter = require('./openrouter');
const modelinfo = require('./modelinfo');

let panel;
let pendingSection = null;
let setupAbort = null; // AbortController of a running download

// Settings the page may change, and the type each must have. Anything else is refused.
const KEYS = {
  apiType: ['openai', 'anthropic', 'chatgpt', 'copilot'],
  baseUrl: 'string',
  chatModel: 'string',
  language: ['', 'en', 'de', 'es', 'fr', 'it', 'pt-br', 'pl', 'cs', 'ru', 'tr', 'ja', 'ko', 'zh-cn'],
  temperature: 'number',
  maxTokens: 'number',
  maxContextChars: 'number',
  fitContext: 'boolean',
  deepThinking: 'boolean',
  'memory.enabled': 'boolean',
  'docs.online': 'boolean',
  'agent.askFirst': 'boolean',
  'agent.look': 'boolean',
  systemPrompt: 'string',
  'agent.stepByStep': ['auto', 'always', 'off'],
  'agent.autoPreview': 'boolean',
  'agent.autoRun': 'boolean',
  'agent.autoContinue': 'boolean',
  'agent.autoRepair': 'boolean',
  'agent.creditLink': 'boolean',
  'autocomplete.enabled': 'boolean',
  'autocomplete.mode': ['fim', 'chat'],
  'autocomplete.model': 'string',
  'autocomplete.debounceMs': 'number',
  'log.saveToDisk': 'boolean',
  'log.includeAutocomplete': 'boolean',
  'home.showOnStartup': 'boolean',
  'update.checkAutomatically': 'boolean',
};

function valid(key, value) {
  const t = KEYS[key];
  if (!t) return false;
  if (Array.isArray(t)) return t.includes(value);
  if (t === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === t;
}

/** Agents from the page: keep only well-formed ones, with sane lengths. */
function cleanAgents(list) {
  if (!Array.isArray(list)) return null;
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const seen = new Set();
  const out = [];
  for (const a of list.slice(0, 30)) {
    const name = str(a && a.name, 40).trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const agent = { name, instructions: str(a.instructions, 8000), mode: a.mode === 'ask' ? 'ask' : 'agent' };
    if (str(a.model, 200)) { agent.model = str(a.model, 200); agent.server = str(a.server, 300); }
    out.push(agent);
  }
  return out;
}

function show(context, section) {
  if (panel) { panel.reveal(); if (section) panel.webview.postMessage({ type: 'goto', id: section }); return; }
  pendingSection = section || null;
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  panel = vscode.window.createWebviewPanel('glazecode.settings', 'Glazecode Settings', vscode.ViewColumn.One, {
    enableScripts: true,
    localResourceRoots: [media],
    retainContextWhenHidden: true,
  });
  panel.iconPath = vscode.Uri.joinPath(media, 'tab-icon.svg');
  panel.webview.html = html(panel.webview, media);
  panel.webview.onDidReceiveMessage(async (m) => {
    const cfg = vscode.workspace.getConfiguration('glazecode');
    switch (m.type) {
      case 'ready':
        await pushState(context);
        if (pendingSection) { panel.webview.postMessage({ type: 'goto', id: pendingSection }); pendingSection = null; }
        return;
      case 'scan': return scan();
      case 'modelsFolder': return pickModelsFolder();
      case 'localSetup': return localSetup(context, String(m.model || ''));
      case 'localCancel': if (setupAbort) setupAbort.abort(); return;
      case 'cloudConnect': return cloudConnect(context, String(m.id || ''));
      case 'chatgptSignIn': return signInChatGPT(context);
      case 'chatgptCancel': if (signInAbort) signInAbort.abort(); return;
      case 'chatgptSignOut': return signOutChatGPT(context);
      case 'chatgptUsage': return vscode.env.openExternal(vscode.Uri.parse(chatgpt.USAGE_URL));
      case 'copilotConnect': return connectCopilot(context);
      case 'copilotCancel': if (copilotAbort) copilotAbort.abort(); return;
      case 'copilotSignOut': return disconnectCopilot(context);
      case 'copilotUsage': return vscode.env.openExternal(vscode.Uri.parse(copilot.USAGE_URL));
      case 'support': {
        const l = supportLinks().find((x) => x.id === m.id);
        if (l) vscode.env.openExternal(vscode.Uri.parse(l.url));
        return;
      }
      case 'cloudKeyPage': {
        const p = localai.CLOUD.find((x) => x.id === m.id);
        if (p) vscode.env.openExternal(vscode.Uri.parse(p.keyUrl));
        return;
      }
      case 'set':
        if (!valid(m.key, m.value)) return;
        await cfg.update(m.key, m.value, vscode.ConfigurationTarget.Global);
        return;
      case 'reset':
        if (!KEYS[m.key]) return;
        await cfg.update(m.key, undefined, vscode.ConfigurationTarget.Global);
        return;
      case 'test': return test();
      case 'saveAgents': {
        const list = cleanAgents(m.agents);
        if (list) await cfg.update('agents', list.length ? list : undefined, vscode.ConfigurationTarget.Global);
        return;
      }
      case 'saveTeam': {
        const t = m.team || {};
        const role = (r) => (r && typeof r.model === 'string' && r.model ? { model: r.model.slice(0, 200), server: String(r.server || '').slice(0, 300) } : undefined);
        const team = { planner: role(t.planner), builder: role(t.builder), reviewer: role(t.reviewer), review: t.review !== false };
        await cfg.update('team', JSON.parse(JSON.stringify(team)), vscode.ConfigurationTarget.Global);
        return;
      }
      case 'forgetModel': {
        if (m.baseUrl === providers.config().baseUrl) return; // the one in use stays
        await connections.forget(context.globalState, String(m.baseUrl || ''));
        return pushState(context);
      }
      case 'connectMore': return vscode.commands.executeCommand('glazecode.setupAI');
      case 'command': {
        const allowed = ['glazecode.welcome', 'glazecode.newExtension', 'glazecode.installMyExtension', 'glazecode.findExtensions', 'glazecode.configureModel', 'glazecode.setApiKey', 'glazecode.openLog', 'glazecode.openLogFile', 'glazecode.checkForUpdates', 'glazecode.chatHistory', 'workbench.action.openSettingsJson', 'workbench.action.selectTheme', 'workbench.action.openSettings', 'workbench.action.showCommands', 'workbench.profiles.actions.manageProfiles', 'workbench.view.extensions', 'workbench.action.openGlobalKeybindings', 'workbench.action.openSnippets', 'workbench.action.tasks.runTask', 'workbench.action.selectIconTheme'];
        if (allowed.includes(m.command)) return vscode.commands.executeCommand(m.command, ...(m.args || []));
        return;
      }
      case 'clearChats': {
        const n = chats.list(context.globalState).length;
        const ok = await vscode.window.showWarningMessage(`Delete all ${n} saved chats? This can't be undone.`, { modal: true }, 'Delete chats');
        if (ok) { await context.globalState.update(chats.KEY, []); pushState(context); }
        return;
      }
    }
  });
  const sub = vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('glazecode') && pushState(context));
  panel.onDidDispose(() => { sub.dispose(); panel = undefined; if (setupAbort) setupAbort.abort(); });
}

async function pushState(context) {
  if (!panel) return;
  const cfg = vscode.workspace.getConfiguration('glazecode');
  const values = {};
  for (const k of Object.keys(KEYS)) values[k] = cfg.get(k);
  const c = providers.config();
  let hasKey = false;
  try { hasKey = !!(await providers.getApiKey(c.baseUrl)); } catch { /* no secret storage */ }
  let plan = { signedIn: false };
  try { plan = await chatgpt.status(); } catch { /* no secret storage */ }
  let cop = { installed: false, signedIn: false };
  try { cop = await copilot.status(); } catch { /* no secret storage */ }
  panel.webview.postMessage({
    type: 'state',
    values,
    hasKey,
    chatgpt: { ...plan, busy: !!signInAbort, active: c.apiType === 'chatgpt' },
    copilot: { ...cop, icon: require('./brandicons').github, busy: !!copilotAbort, active: c.apiType === 'copilot', connected: connections.list(context.globalState).some((x) => x.baseUrl === copilot.ID) },
    honest: modelinfo.honest(c.baseUrl, c.chatModel),
    chats: chats.list(context.globalState).length,
    version: context.extension.packageJSON.version,
    support: supportLinks().map(({ id, name, icon }) => ({ id, name, icon })),
    cloud: localai.CLOUD.map(({ prefer, ...p }) => p),
    catalog: localai.CATALOG,
    agents: cfg.get('agents', []),
    team: cfg.get('team', {}),
    connections: connections.menu(context.globalState),
  });
}

async function test() {
  const c = providers.config();
  const t0 = Date.now();
  try {
    const models = await providers.listModels(c.apiType, c.baseUrl);
    const n = Array.isArray(models) ? models.length : 0;
    const has = c.chatModel && Array.isArray(models) && models.some((x) => (x.id || x) === c.chatModel);
    panel && panel.webview.postMessage({ type: 'test', ok: true, text: `Connected in ${Date.now() - t0} ms · ${n} model${n === 1 ? '' : 's'}${c.chatModel ? (has ? ` · ${c.chatModel} is available` : ` · ${c.chatModel} not in the list`) : ''}` });
  } catch (e) {
    panel && panel.webview.postMessage({ type: 'test', ok: false, text: String(e.message || e).split('\n')[0] });
  }
}

// ---------- AI setup: run a model on this PC, or connect a cloud one ----------

const post = (m) => panel && panel.webview.postMessage(m);

async function scan() {
  try {
    const [hw, ollama] = await Promise.all([localai.detect(), localai.status()]);
    const plan = localai.recommend(hw);
    post({ type: 'scan', hw, plan, ollama, current: providers.config() });
  } catch (e) {
    post({ type: 'scan', error: String(e.message || e) });
  }
}

let moving = false;

/** Let Ollama keep its models on another drive, moving the ones already downloaded. */
async function pickModelsFolder() {
  if (moving) return;
  const [current, drives, ollama] = await Promise.all([localai.modelsDir(), localai.drives(), localai.status()]);
  const here = path.parse(current).root.toUpperCase();
  const items = drives.map((d) => ({
    label: `$(database) ${d.root}`,
    description: `${gb(d.free)} free of ${gb(d.size)}${d.root.toUpperCase() === here ? ' · models are here now' : ''}`,
    target: path.join(d.root, 'Ollama', 'models'),
  }));
  items.push({ label: '$(folder-opened) Choose a folder…', pick: true });
  if (current.toLowerCase() !== localai.DEFAULT_MODELS.toLowerCase()) items.push({ label: '$(discard) Back to the default folder', description: localai.DEFAULT_MODELS, target: localai.DEFAULT_MODELS });
  const choice = await vscode.window.showQuickPick(items, { title: 'Where should Ollama keep its models?', placeHolder: `Now: ${current}` });
  if (!choice) return;
  let target = choice.target;
  if (choice.pick) {
    const uri = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Keep models here', title: 'Folder for Ollama models' });
    if (!uri || !uri[0]) return;
    target = uri[0].fsPath;
  }
  if (path.resolve(target).toLowerCase() === path.resolve(current).toLowerCase()) return;
  const have = ollama.models.length;
  const size = ollama.models.reduce((n, m) => n + (m.size || 0), 0);
  const buttons = have ? ['Move my models', 'Start empty there'] : ['Use this folder'];
  const ok = await vscode.window.showInformationMessage(
    have ? `Move your ${have} downloaded model${have === 1 ? '' : 's'} (${gb(size)}) to ${target}?` : `Keep Ollama's models in ${target}?`,
    { modal: true, detail: `Ollama stops for a moment and starts again with the new folder. ${have ? 'Moving takes a few minutes for big models. The old copies are deleted only after every model works from the new folder.' : ''}`.trim() },
    ...buttons,
  );
  if (!ok) return;
  moving = true;
  const say = (text, fraction) => post({ type: 'modelsMove', text, fraction });
  try {
    const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Ollama models' }, (p) => {
      let last = 0;
      return localai.moveModels(target, { move: ok === 'Move my models' }, (text, fraction) => {
        say(text, fraction);
        const pct = Math.round(fraction * 100);
        p.report({ message: text, increment: pct - last }); last = pct;
      });
    });
    const done = r.missing && r.missing.length
      ? `Models now live in ${target}, but Ollama doesn't list ${r.missing.join(', ')} there yet, so the old copies were kept.`
      : `Ollama now keeps its models in ${target}.`;
    say(done, 1);
    vscode.window.showInformationMessage(done);
  } catch (e) {
    say(String(e.message || e), -1);
    vscode.window.showErrorMessage(`Glazecode: ${e.message}`);
  } finally {
    moving = false;
    scan();
  }
}

/** Extra headers belong to the old server (e.g. a Cloudflare Access token): never send them to the new one. */
async function dropExtraHeaders(cfg) {
  const h = cfg.get('extraHeaders');
  if (h && Object.keys(h).length) await cfg.update('extraHeaders', undefined, vscode.ConfigurationTarget.Global);
}

const gb = (n) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + ' GB';

async function localSetup(context, modelId) {
  const model = localai.CATALOG.find((m) => m.id === modelId);
  if (!model || setupAbort) return;
  let ollama = await localai.status();
  const needInstall = !ollama.running && !ollama.exe;
  const have = ollama.models.some((m) => m.id === model.id || m.id === model.id + ':latest');
  const steps = [];
  if (needInstall) steps.push('download the official Ollama app from ollama.com (about 1 GB), check that it is signed by Ollama, and install it for your Windows user');
  if (!have) steps.push(`download ${model.name} (${gb(model.download)})`);
  steps.push('point Glazecode at it (your current model settings are replaced)');
  const ok = await vscode.window.showInformationMessage(
    `Set up ${model.name} on this PC?`,
    { modal: true, detail: 'Glazecode will:\n• ' + steps.join('\n• ') + '\n\nThe model then runs only on this PC. Nothing you write is sent anywhere.' },
    'Download & connect');
  if (ok !== 'Download & connect') return post({ type: 'setupDone', ok: false, cancelled: true });

  setupAbort = new AbortController();
  const signal = setupAbort.signal;
  let lastStage = '';
  let lastPost = 0;
  const progress = (p) => { // at most ~8 updates a second, but every new step right away
    const now = Date.now();
    if (p.stage === lastStage && now - lastPost < 120) return;
    lastStage = p.stage;
    lastPost = now;
    post({ type: 'progress', ...p });
  };
  try {
    if (needInstall) await localai.install(progress, signal);
    else if (!ollama.running) {
      progress({ stage: 'start' });
      if (!(await localai.start())) throw new Error('Ollama is installed but did not start. Open "Ollama" from the Start menu, then try again.');
    }
    if (!have) await localai.pull(model.id, progress, signal);
    progress({ stage: 'tune' });
    const plan = localai.recommend(await localai.detect());
    const name = await localai.tune(model.id, plan.numCtx);
    progress({ stage: 'connect' });
    const cfg = vscode.workspace.getConfiguration('glazecode');
    await dropExtraHeaders(cfg);
    for (const [k, v] of Object.entries(localai.connectSettings(name, plan))) await cfg.update(k, v, vscode.ConfigurationTarget.Global);
    progress({ stage: 'check' });
    const ids = await providers.listModels('openai', localai.OLLAMA + '/v1', '', {});
    if (!ids.includes(name)) throw new Error(`Ollama is running but doesn't list ${name}.`);
    post({ type: 'setupDone', ok: true, model: name, text: `${model.name} runs on this PC and Glazecode is connected to it.` });
    pushState(context);
  } catch (e) {
    const cancelled = signal.aborted;
    post({ type: 'setupDone', ok: false, cancelled, text: cancelled ? 'Stopped. Already downloaded parts are kept, so the next try continues where it stopped.' : String(e.message || e) });
  } finally {
    setupAbort = null;
  }
}

/** OpenRouter: no model to choose. The best free one is used, and Glazecode switches by itself. */
async function connectFree(context, p, key, perDay) {
  await providers.storeApiKey(p.baseUrl, key);
  const cfg = vscode.workspace.getConfiguration('glazecode');
  const model = openrouter.AUTO;
  await dropExtraHeaders(cfg);
  await connections.forget(context.globalState, p.baseUrl); // a list from before may have models that cost money
  await connections.remember(context.globalState, { apiType: p.apiType, baseUrl: p.baseUrl, model, models: openrouter.names(), maxContextChars: 60000, autocompleteMode: 'chat' });
  const set = { apiType: p.apiType, baseUrl: p.baseUrl, chatModel: model, maxContextChars: 60000, 'autocomplete.mode': 'chat', 'autocomplete.model': '' };
  for (const [k, v] of Object.entries(set)) await cfg.update(k, v, vscode.ConfigurationTarget.Global);
  post({ type: 'cloud', id: p.id, ok: true, text: `Connected. Only free models are used, best first (now ${openrouter.names()[0]}).${perDay ? ` Your account gets ${perDay} free requests a day.` : ''}` });
  pushState(context);
}

async function cloudConnect(context, id) {
  const p = localai.CLOUD.find((x) => x.id === id);
  if (!p) return;
  const key = await vscode.window.showInputBox({
    title: `Connect ${p.name}`,
    prompt: `Paste your ${p.name} API key. It is kept in Windows' secure storage and only sent to ${new URL(p.baseUrl).host}.`,
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim().length < 8 ? 'That looks too short for an API key' : undefined),
  });
  if (!key) return post({ type: 'cloud', id, ok: false, cancelled: true });
  post({ type: 'cloud', id, busy: true, text: 'checking the key…' });
  let ids;
  let perDay = 0;
  try {
    if (p.id === 'openrouter') perDay = await providers.checkOpenRouterKey(p.baseUrl, key.trim());
    ids = await providers.listModels(p.apiType, p.baseUrl, key.trim(), {});
  } catch (e) {
    return post({ type: 'cloud', id, ok: false, text: providers.isAuthError(e) ? 'The key was refused. Check that you copied all of it.' : String(e.message || e).split('\n')[0] });
  }
  if (!ids.length) return post({ type: 'cloud', id, ok: false, text: 'The key works, but this account has no models available.' });
  if (p.id === 'openrouter') {
    if (!openrouter.names().length) return post({ type: 'cloud', id, ok: false, text: 'OpenRouter has no free models right now. Try again later.' });
    return connectFree(context, p, key.trim(), perDay);
  }
  const sorted = localai.sortModels(p, ids);
  const pick = await vscode.window.showQuickPick(sorted.map((m, i) => ({ label: m, description: i === 0 ? 'suggested for code' : '' })), {
    title: `${p.name}: which model should Glazecode use?`, placeHolder: 'The first one is a good choice for building apps', ignoreFocusOut: true,
  });
  if (!pick) return post({ type: 'cloud', id, ok: false, cancelled: true });
  await providers.storeApiKey(p.baseUrl, key.trim());
  const cfg = vscode.workspace.getConfiguration('glazecode');
  const set = { apiType: p.apiType, baseUrl: p.baseUrl, chatModel: pick.label, maxContextChars: 60000, 'autocomplete.mode': 'chat', 'autocomplete.model': '' };
  await dropExtraHeaders(cfg);
  await connections.remember(context.globalState, { apiType: p.apiType, baseUrl: p.baseUrl, model: pick.label, models: sorted.slice(0, 12), maxContextChars: 60000, autocompleteMode: 'chat' });
  for (const [k, v] of Object.entries(set)) await cfg.update(k, v, vscode.ConfigurationTarget.Global);
  post({ type: 'cloud', id, ok: true, text: `Connected to ${p.name} · ${pick.label}` });
  pushState(context);
}

let signInAbort = null;

/** Sign in with ChatGPT, pick a model and switch the chat to it. Also used by the command palette. */
async function signInChatGPT(context) {
  if (signInAbort) return;
  signInAbort = new AbortController();
  pushState(context);
  const signIn = async () => {
    post({ type: 'chatgpt', busy: true, text: 'Waiting for you to sign in in your browser…' });
    await chatgpt.signIn(signInAbort.signal);
    post({ type: 'chatgpt', busy: true, text: 'Signed in. Asking which models your plan includes…' });
  };
  let ids;
  try {
    const now = await chatgpt.status();
    if (!now.signedIn || !now.planUsage) await signIn();
    try {
      ids = await chatgpt.listModels();
    } catch (e) {
      if (e.name !== 'SignInNeeded') throw e;
      await signIn(); // the saved sign-in ran out
      ids = await chatgpt.listModels();
    }
  } catch (e) {
    post({ type: 'chatgpt', ok: false, cancelled: !!e.cancelled, text: e.cancelled ? '' : String(e.message || e).split('\n')[0] });
    if (!panel && !e.cancelled) vscode.window.showErrorMessage(`Glazecode: ${e.message}`);
    return false;
  } finally {
    signInAbort = null;
    pushState(context);
  }
  if (!ids.length) { post({ type: 'chatgpt', ok: false, text: 'You\'re signed in, but OpenAI lists no models for your plan yet.' }); return false; }
  const pick = await vscode.window.showQuickPick(ids.map((m, i) => ({ label: m, description: i === 0 ? 'suggested' : '' })), {
    title: 'ChatGPT plan: which model should Glazecode use?', placeHolder: 'The first one is a good choice', ignoreFocusOut: true,
  });
  if (!pick) { post({ type: 'chatgpt', ok: true, text: 'Signed in. Pick a model in the chat\'s model menu.' }); }
  const cfg = vscode.workspace.getConfiguration('glazecode');
  const model = pick ? pick.label : ids[0];
  await connections.remember(context.globalState, { apiType: 'chatgpt', baseUrl: chatgpt.ID, model, models: ids.slice(0, 12), maxContextChars: 60000, autocompleteMode: 'chat' });
  if (pick) {
    await dropExtraHeaders(cfg);
    const set = { apiType: 'chatgpt', baseUrl: chatgpt.ID, chatModel: model, maxContextChars: 60000, 'autocomplete.mode': 'chat', 'autocomplete.model': '' };
    for (const [k, v] of Object.entries(set)) await cfg.update(k, v, vscode.ConfigurationTarget.Global);
    post({ type: 'chatgpt', ok: true, text: `Connected · ${model}. Your ChatGPT plan pays for it.` });
    if (!panel) vscode.window.showInformationMessage(`Glazecode now uses ${model} through your ChatGPT plan.`);
  }
  pushState(context);
  return !!pick;
}

async function signOutChatGPT(context) {
  const ok = await vscode.window.showWarningMessage('Sign out of ChatGPT? Glazecode will stop using your plan.', { modal: true }, 'Sign out');
  if (!ok) return;
  const revoked = await chatgpt.signOut();
  await connections.forget(context.globalState, chatgpt.ID);
  if (providers.config().apiType === 'chatgpt') {
    const cfg = vscode.workspace.getConfiguration('glazecode');
    const other = connections.list(context.globalState)[0];
    if (other && other.models[0]) await connections.use(context.globalState, other.baseUrl, other.models[0]);
    else for (const k of ['apiType', 'baseUrl', 'chatModel']) await cfg.update(k, undefined, vscode.ConfigurationTarget.Global);
  }
  post({ type: 'chatgpt', ok: true, text: revoked ? 'Signed out.' : 'Signed out here. OpenAI didn\'t confirm, so you can also remove Glazecode in ChatGPT → Settings → Connected apps.' });
  pushState(context);
}

let copilotAbort = null;
const say = (m) => post({ type: 'copilot', ...m });

/** Set up the Copilot add-on if needed, sign in to GitHub, pick a model and switch the chat to it. */
async function connectCopilot(context) {
  if (copilotAbort) return;
  copilotAbort = new AbortController();
  const signal = copilotAbort.signal;
  pushState(context);
  try {
    if (!copilot.supported()) {
      vscode.window.showInformationMessage('GitHub Copilot works in the Windows version of Glazecode for now. On this computer, connect a model on this PC (Ollama) or another provider.');
      return say({ cancelled: true });
    }
    if (!copilot.installed()) {
      const go = await vscode.window.showInformationMessage(
        `GitHub Copilot runs through GitHub's official Copilot add-on. Glazecode downloads it once (${copilot.DOWNLOAD_MB} MB, about 230 MB on disk) from the npm registry and checks every file against its published checksum.`,
        { modal: true }, 'Download and continue',
      );
      if (!go) return say({ cancelled: true });
      const run = (report) => copilot.install((done, total) => {
        const pct = Math.round((done / total) * 100);
        say({ busy: true, text: `Downloading the Copilot add-on… ${pct}% of ${copilot.DOWNLOAD_MB} MB` });
        if (report) report(pct);
      }, signal);
      if (panel) await run();
      else {
        let last = 0;
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Downloading the Copilot add-on', cancellable: true }, (p, tok) => {
          tok.onCancellationRequested(() => copilotAbort && copilotAbort.abort());
          return run((pct) => { p.report({ increment: pct - last, message: `${pct}%` }); last = pct; });
        });
      }
    }

    if (!(await copilot.githubToken(false))) {
      const how = await vscode.window.showQuickPick([
        { label: '$(github) Sign in with GitHub', description: 'recommended', id: 'signin' },
        { label: '$(key) Paste a GitHub token', description: 'a fine-grained token with the "Copilot Requests" permission', id: 'token' },
      ], { title: 'GitHub Copilot: which GitHub account?', placeHolder: 'The account needs Copilot (Free, Pro, Pro+ or the free one for students)', ignoreFocusOut: true });
      if (!how) return say({ cancelled: true });
      if (how.id === 'token') {
        const tok = await vscode.window.showInputBox({
          title: 'GitHub token for Copilot', password: true, ignoreFocusOut: true,
          prompt: 'github.com → Settings → Developer settings → Fine-grained tokens → give it the "Copilot Requests" permission. Classic tokens (ghp_) don\'t work with Copilot. Kept in Windows Credential Manager.',
          validateInput: (v) => (/^ghp_/.test(v.trim()) ? 'Classic tokens (ghp_) don\'t work with Copilot: use a fine-grained token' : v.trim().length < 20 ? 'That looks too short for a token' : undefined),
        });
        if (!tok) return say({ cancelled: true });
        await copilot.storeToken(tok.trim());
      } else {
        say({ busy: true, text: 'Waiting for you to sign in to GitHub…' });
        if (!(await copilot.githubToken(true))) return say({ ok: false, text: 'GitHub sign-in was cancelled.' });
      }
    }

    say({ busy: true, text: 'Starting Copilot and asking which models your plan includes…' });
    const models = await copilot.listModels();
    if (!models.length) return say({ ok: false, text: 'Copilot answered, but lists no models for this account.' });
    const cost = (m) => (m.cost === null ? '' : m.cost === 0 ? 'included, no premium requests' : `${m.cost} premium request${m.cost === 1 ? '' : 's'} per message`);
    const pick = await vscode.window.showQuickPick(models.map((m) => ({ label: m.id, description: m.name !== m.id ? m.name : '', detail: cost(m) })), {
      title: 'GitHub Copilot: which model should Glazecode use?', placeHolder: 'Each message in Glazecode counts as one request on your Copilot plan', ignoreFocusOut: true,
    });
    const ids = models.map((m) => m.id);
    await connections.remember(context.globalState, { apiType: 'copilot', baseUrl: copilot.ID, model: pick ? pick.label : ids[0], models: ids.slice(0, 16), maxContextChars: 60000, autocompleteMode: 'chat' });
    if (!pick) return say({ ok: true, text: 'Copilot is ready. Pick a model in the chat\'s model menu.' });
    const cfg = vscode.workspace.getConfiguration('glazecode');
    await dropExtraHeaders(cfg);
    const set = { apiType: 'copilot', baseUrl: copilot.ID, chatModel: pick.label, maxContextChars: 60000, 'autocomplete.mode': 'chat', 'autocomplete.model': '' };
    for (const [k, v] of Object.entries(set)) await cfg.update(k, v, vscode.ConfigurationTarget.Global);
    say({ ok: true, text: `Connected · ${pick.label}. Your Copilot plan pays for it.` });
    if (!panel) vscode.window.showInformationMessage(`Glazecode now uses ${pick.label} through GitHub Copilot.`);
    return true;
  } catch (e) {
    const cancelled = signal.aborted || e.name === 'AbortError';
    say({ ok: false, cancelled, text: cancelled ? '' : String(e.message || e).split('\n')[0] });
    if (!panel && !cancelled) vscode.window.showErrorMessage(`Glazecode: ${e.message}`);
    return false;
  } finally {
    copilotAbort = null;
    pushState(context);
  }
}

async function disconnectCopilot(context) {
  const choice = await vscode.window.showWarningMessage('Stop using GitHub Copilot in Glazecode?', { modal: true, detail: 'Your GitHub sign-in stays (the GitHub panel uses it too). You can also remove the Copilot add-on to free about 230 MB.' }, 'Stop using Copilot', 'Stop and remove the add-on');
  if (!choice) return;
  await copilot.storeToken('');
  if (choice.includes('remove')) await copilot.uninstall();
  else await copilot.stop();
  await connections.forget(context.globalState, copilot.ID);
  if (providers.config().apiType === 'copilot') {
    const cfg = vscode.workspace.getConfiguration('glazecode');
    const other = connections.list(context.globalState)[0];
    if (other && other.models[0]) await connections.use(context.globalState, other.baseUrl, other.models[0]);
    else for (const k of ['apiType', 'baseUrl', 'chatModel']) await cfg.update(k, undefined, vscode.ConfigurationTarget.Global);
  }
  say({ ok: true, text: choice.includes('remove') ? 'Copilot is off and the add-on was removed.' : 'Copilot is off.' });
  pushState(context);
}

function supportLinks() {
  let sup = {};
  try { sup = require(require('path').join(vscode.env.appRoot, 'product.json')).glazecodeSupport || {}; } catch { /* dev host */ }
  const icons = require('./brandicons');
  const out = [];
  if (sup.kofi) out.push({ id: 'kofi', name: 'Ko-fi', url: `https://ko-fi.com/${sup.kofi}`, icon: icons.kofi });
  return out;
}

function html(webview, media) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'settings.css'));
  const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'settings.js'));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${css}"><title>Glazecode Settings</title></head>
<body><div id="app"></div><script nonce="${nonce}" src="${js}"></script></body></html>`;
}

module.exports = { show, signInChatGPT, connectCopilot, _valid: valid };
