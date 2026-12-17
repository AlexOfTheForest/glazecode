// "Connect AI Model" flow and first-run experience.
const vscode = require('vscode');
const providers = require('./providers');
const openrouter = require('./openrouter');

const PRESETS = [
  { label: '$(account) Sign in with ChatGPT', description: 'use your ChatGPT Plus or Pro plan, no API key', chatgpt: true },
  { label: '$(github) GitHub Copilot', description: 'use your Copilot plan (free for students), no API key', copilot: true },
  { label: '$(server-process) Ollama', description: 'local · http://localhost:11434/v1', apiType: 'openai', baseUrl: 'http://localhost:11434/v1', local: true },
  { label: '$(server-process) LM Studio', description: 'local · http://localhost:1234/v1', apiType: 'openai', baseUrl: 'http://localhost:1234/v1', local: true },
  { label: '$(server-process) llama.cpp server', description: 'local · http://localhost:8080/v1', apiType: 'openai', baseUrl: 'http://localhost:8080/v1', local: true },
  { label: '$(globe) Other OpenAI-compatible server…', description: 'vLLM, LocalAI, your home server, OpenRouter, Groq…', apiType: 'openai', custom: true },
  { label: '$(globe) Anthropic-compatible API…', description: 'Messages API', apiType: 'anthropic', custom: true, defaultUrl: 'https://api.anthropic.com/v1' },
];

async function configureModel() {
  const preset = await vscode.window.showQuickPick(PRESETS, {
    title: 'Connect your AI model (1/3): where does it run?',
    placeHolder: 'Glazecode only ever talks to the endpoint you choose here',
  });
  if (!preset) return false;
  if (preset.chatgpt) return vscode.commands.executeCommand('glazecode.signInChatGPT');
  if (preset.copilot) return vscode.commands.executeCommand('glazecode.connectCopilot');

  let baseUrl = preset.baseUrl;
  if (preset.custom) {
    baseUrl = await vscode.window.showInputBox({
      title: 'Connect your AI model: base URL',
      prompt: 'The URL that /chat/completions (or /messages) is under',
      value: preset.defaultUrl || 'http://192.168.1.10:11434/v1',
      ignoreFocusOut: true,
      validateInput: (v) => (/^https?:\/\/.+/.test(v.trim()) ? undefined : 'Must start with http:// or https://'),
    });
    if (!baseUrl) return false;
    baseUrl = baseUrl.trim().replace(/\/+$/, '');
  }

  let key = await providers.getApiKey(baseUrl);
  if (!preset.local) {
    const entered = await askKey(baseUrl, 'Connect your AI model (2/3): paste the API key or token from your server. Leave empty only if your server has no key.');
    if (entered === undefined) return false;
    key = entered || key;
  }

  let models = [];
  const list = () => vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Asking ${baseUrl} for its models…` },
    () => providers.listModels(preset.apiType, baseUrl, key),
  );
  try {
    try {
      models = await list();
    } catch (e) {
      if (!providers.isAuthError(e)) throw e;
      // The server wants a key: ask for it right here instead of failing later.
      const entered = await askKey(baseUrl, `${new URL(baseUrl).host} needs an API key (it answered ${e.status}). Paste the token your server gave you.`);
      if (entered === undefined) return false;
      key = entered;
      models = await list();
    }
  } catch (e) {
    const choice = await vscode.window.showWarningMessage(
      `Couldn't list models: ${e.message.split('\n')[0]}`,
      'Type model name', 'Cancel',
    );
    if (choice !== 'Type model name') return false;
  }

  const chatModel = await pickModel(models, 'Connect your AI model (3/3): chat & edit model', 'Use a capable instruct/coder model, e.g. qwen2.5-coder:14b');
  if (!chatModel) return false;

  const acItems = [
    { label: 'Same as chat model', value: '' },
    ...models.filter((m) => m !== chatModel).map((m) => ({ label: m, value: m, description: /coder|code|starcoder|deepseek/i.test(m) ? 'coder model' : '' })),
    { label: 'Turn autocomplete off', value: null },
  ];
  // the free models only get so many requests a day, so there are no suggestions while typing on them
  const ac = openrouter.isAuto(baseUrl, chatModel) ? { value: '' } : await vscode.window.showQuickPick(acItems, {
    title: 'Autocomplete model (optional)',
    placeHolder: 'A small, fast coder model works best (e.g. qwen2.5-coder:1.5b)',
  });

  const cfg = vscode.workspace.getConfiguration('glazecode');
  const G = vscode.ConfigurationTarget.Global;
  await providers.storeApiKey(baseUrl, key);
  await cfg.update('apiType', preset.apiType, G);
  await cfg.update('baseUrl', baseUrl, G);
  await cfg.update('chatModel', chatModel, G);
  if (ac) {
    if (ac.value === null) await cfg.update('autocomplete.enabled', false, G);
    else { await cfg.update('autocomplete.enabled', true, G); await cfg.update('autocomplete.model', ac.value, G); }
  }
  vscode.window.showInformationMessage(`Connected to ${chatModel} at ${baseUrl}. Press Ctrl+L to chat, Ctrl+I to edit.`);
  return true;
}

async function askKey(baseUrl, prompt) {
  const key = await vscode.window.showInputBox({
    title: `API key for ${baseUrl}`,
    prompt: prompt || `Stored in ${process.platform === 'darwin' ? 'the macOS Keychain' : process.platform === 'linux' ? 'your system keyring' : 'Windows Credential Manager'}, never in settings or logs. Leave empty to remove.`,
    password: true,
    ignoreFocusOut: true,
    placeHolder: 'Paste your API token',
  });
  if (key === undefined) return undefined;
  if (key.trim() && providers.isPlainHttpRemote(baseUrl)) {
    const go = await vscode.window.showWarningMessage(
      `${baseUrl} uses plain http://, so this key would travel over the internet unencrypted. Use https:// if your server supports it.`,
      { modal: true },
      'Use anyway',
    );
    if (go !== 'Use anyway') return undefined;
  }
  return key.trim();
}

async function pickModel(models, title, placeHolder) {
  if (models.length) {
    const pick = await vscode.window.showQuickPick(
      [...models.map((m) => ({ label: m })), { label: '$(edit) Type a model name…', manual: true }],
      { title, placeHolder },
    );
    if (!pick) return undefined;
    if (!pick.manual) return pick.label;
  }
  const typed = await vscode.window.showInputBox({ title, prompt: 'Exact model id as your server knows it', ignoreFocusOut: true });
  return typed && typed.trim();
}

async function setApiKey() {
  const { baseUrl, apiType } = providers.config();
  // a plan has no key: sign in again
  if (apiType === 'chatgpt') return vscode.commands.executeCommand('glazecode.signInChatGPT');
  if (apiType === 'copilot') return vscode.commands.executeCommand('glazecode.connectCopilot');
  const key = await askKey(baseUrl);
  if (key === undefined) return false;
  await providers.storeApiKey(baseUrl, key);
  vscode.window.showInformationMessage(key ? `API key saved for ${baseUrl}.` : 'API key removed.');
  return true;
}

// Default "look" applied once on first launch, only for settings the user hasn't set themselves.
const LOOK = {
  'workbench.colorTheme': 'Glazecode Dark',
  'workbench.activityBar.location': 'top',
  'workbench.startupEditor': 'none',
  'window.commandCenter': true,
  'editor.fontFamily': "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, monospace",
  'editor.fontLigatures': true,
  'editor.fontSize': 14,
  'editor.lineHeight': 1.6,
  'editor.padding.top': 14,
  'editor.minimap.enabled': false,
  'editor.cursorBlinking': 'phase',
  'editor.cursorSmoothCaretAnimation': 'on',
  'editor.smoothScrolling': true,
  'editor.bracketPairColorization.enabled': true,
  'editor.guides.bracketPairs': 'active',
  'editor.renderLineHighlight': 'all',
  'editor.stickyScroll.enabled': true,
  'workbench.list.smoothScrolling': true,
  'workbench.tree.indent': 14,
  'workbench.tree.renderIndentGuides': 'onHover',
  'terminal.integrated.fontSize': 13,
  'terminal.integrated.cursorStyle': 'line',
  'breadcrumbs.enabled': true,
};

// Look settings, applied once per version of the look (only where the user hasn't chosen something).
const LOOK_VERSIONS = [
  ['glazecode.lookApplied', LOOK],
  ['glazecode.look2Applied', { 'window.menuBarVisibility': 'compact', 'workbench.layoutControl.enabled': false, 'workbench.activityBar.location': 'top' }],
  // the editor's own chat is for Copilot; without it the right side shows an empty "Chat" panel
  ['glazecode.look3Applied', { 'chat.disableAIFeatures': true }],
];

async function applyLookOnce(context) {
  for (const [flag, settings] of LOOK_VERSIONS) {
    if (context.globalState.get(flag)) continue;
    for (const [key, value] of Object.entries(settings)) {
      const dot = key.lastIndexOf('.');
      const section = vscode.workspace.getConfiguration(key.slice(0, dot));
      const info = section.inspect(key.slice(dot + 1));
      if (info && info.globalValue === undefined) {
        try { await section.update(key.slice(dot + 1), value, vscode.ConfigurationTarget.Global); } catch { /* setting may not exist in this version */ }
      }
    }
    await context.globalState.update(flag, true);
  }
}

module.exports = { configureModel, setApiKey, applyLookOnce };
