// Glazecode's own start screen (replaces the stock welcome page).
const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const providers = require('./providers');
const log = require('./log');
const updater = require('./updater');

let panel;

function show(context) {
  if (panel) { panel.reveal(); return; }
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  panel = vscode.window.createWebviewPanel('glazecode.home', 'Home', vscode.ViewColumn.One, {
    enableScripts: true,
    localResourceRoots: [media],
  });
  panel.iconPath = vscode.Uri.joinPath(media, 'tab-icon.svg');
  panel.webview.html = html(panel.webview, media);
  panel.onDidDispose(() => { panel = undefined; });
  panel.webview.onDidReceiveMessage(async (m) => {
    switch (m.type) {
      case 'ready': return pushState(context);
      case 'command': return vscode.commands.executeCommand(m.command, ...(m.args || []));
      case 'openRecent': return vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.parse(m.uri), { forceReuseWindow: true });
      case 'toggleStartup':
        return vscode.workspace.getConfiguration('glazecode').update('home.showOnStartup', !!m.value, vscode.ConfigurationTarget.Global);
    }
  });
  const sub = vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('glazecode') && pushState(context));
  const sub2 = updater.onDidChange(() => pushState(context));
  panel.onDidDispose(() => { sub.dispose(); sub2.dispose(); });
}

async function recent() {
  try {
    const r = await vscode.commands.executeCommand('_workbench.getRecentlyOpened');
    return (r.workspaces || [])
      .map((w) => w.folderUri || (w.workspace && w.workspace.configPath))
      .filter(Boolean)
      .slice(0, 7)
      .map((u) => {
        const p = u.scheme === 'file' ? u.fsPath : u.toString();
        return { label: path.basename(p.replace(/[\\/]+$/, '')) || p, path: p, uri: u.toString() };
      });
  } catch { return []; }
}

async function pushState(context) {
  if (!panel) return;
  const c = providers.config();
  let host = c.baseUrl;
  try { host = new URL(c.baseUrl).host; } catch { /* keep */ }
  const state = {
    type: 'state',
    recent: await recent(),
    model: c.chatModel,
    autocomplete: vscode.workspace.getConfiguration('glazecode').get('autocomplete.enabled', true) ? c.autocompleteModel : '',
    host,
    requests: log.count(),
    showOnStartup: vscode.workspace.getConfiguration('glazecode').get('home.showOnStartup', true),
    version: updater.currentVersion() || context.extension.packageJSON.version,
    base: vscode.version,
    online: null,
    update: updater.available(),
  };
  panel.webview.postMessage(state);
  if (c.chatModel) {
    try {
      await providers.listModels(c.apiType, c.baseUrl);
      state.online = true;
    } catch { state.online = false; }
    state.requests = log.count();
    if (panel) panel.webview.postMessage(state);
  }
}

async function maybeShowOnStartup(context) {
  const enabled = vscode.workspace.getConfiguration('glazecode').get('home.showOnStartup', true);
  if (!enabled) return;
  // The stock welcome page can open on the very first launch: replace it with Glazecode's home.
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs);
  const stock = tabs.filter((t) => !(t.input instanceof vscode.TabInputText) && /^(Welcome|Walkthrough)/.test(t.label));
  if (stock.length) await vscode.window.tabGroups.close(stock);
  if (tabs.length === stock.length) show(context);
}

function html(webview, media) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'home.css'));
  const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'home.js'));
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
</head><body><div id="app"></div><script nonce="${nonce}" src="${js}"></script></body></html>`;
}

module.exports = { show, maybeShowOnStartup };
