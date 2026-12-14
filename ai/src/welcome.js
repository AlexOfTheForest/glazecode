// First start: pick a language, then an optional tour. Also reachable later from Settings.
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const providers = require('./providers');

const DONE_KEY = 'glazecode.onboarded';

// code, name in that language, English name, editor language pack (from Open VSX), editor locale
const LANGS = [
  ['en', 'English', 'English', null, 'en'],
  ['de', 'Deutsch', 'German', 'MS-CEINTL.vscode-language-pack-de', 'de'],
  ['es', 'Español', 'Spanish', 'MS-CEINTL.vscode-language-pack-es', 'es'],
  ['fr', 'Français', 'French', 'MS-CEINTL.vscode-language-pack-fr', 'fr'],
  ['it', 'Italiano', 'Italian', 'MS-CEINTL.vscode-language-pack-it', 'it'],
  ['pt-br', 'Português (Brasil)', 'Portuguese', 'MS-CEINTL.vscode-language-pack-pt-BR', 'pt-br'],
  ['pl', 'Polski', 'Polish', 'MS-CEINTL.vscode-language-pack-pl', 'pl'],
  ['cs', 'Čeština', 'Czech', 'MS-CEINTL.vscode-language-pack-cs', 'cs'],
  ['ru', 'Русский', 'Russian', 'MS-CEINTL.vscode-language-pack-ru', 'ru'],
  ['tr', 'Türkçe', 'Turkish', 'MS-CEINTL.vscode-language-pack-tr', 'tr'],
  ['ja', '日本語', 'Japanese', 'MS-CEINTL.vscode-language-pack-ja', 'ja'],
  ['ko', '한국어', 'Korean', 'MS-CEINTL.vscode-language-pack-ko', 'ko'],
  ['zh-cn', '简体中文', 'Chinese (Simplified)', 'MS-CEINTL.vscode-language-pack-zh-hans', 'zh-cn'],
];

let panel;
let hooks = {};

/** The language the chat should answer in, or '' to follow the user. */
function answerLanguage() {
  const code = vscode.workspace.getConfiguration('glazecode').get('language', '');
  const l = LANGS.find((x) => x[0] === code);
  return l && code !== 'en' ? l[2] : '';
}

function guess() {
  const sys = (Intl.DateTimeFormat().resolvedOptions().locale || 'en').toLowerCase();
  const hit = LANGS.find((l) => sys === l[0] || sys.startsWith(l[0].split('-')[0] + '-') || sys === l[0].split('-')[0]);
  return hit ? hit[0] : 'en';
}

/** Show on the very first start. Returns true when it was shown. */
function maybeShow(context, h) {
  hooks = h || hooks;
  if (context.globalState.get(DONE_KEY)) return false;
  show(context);
  return true;
}

function show(context, h) {
  if (h) hooks = h;
  if (panel) { panel.reveal(); return; }
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  panel = vscode.window.createWebviewPanel('glazecode.welcome', 'Welcome', vscode.ViewColumn.One, { enableScripts: true, localResourceRoots: [media] });
  panel.iconPath = vscode.Uri.joinPath(media, 'tab-icon.svg');
  panel.webview.html = html(panel.webview, media);
  panel.onDidDispose(() => { panel = undefined; });
  let needsRestart = false;
  panel.webview.onDidReceiveMessage(async (m) => {
    const cfg = vscode.workspace.getConfiguration('glazecode');
    switch (m.type) {
      case 'ready': {
        const c = providers.config();
        panel.webview.postMessage({ type: 'init', lang: cfg.get('language', '') || guess(), langs: LANGS.map(([code, name, en]) => ({ code, name, en })), model: c.chatModel || '', editorLang: vscode.env.language });
        return;
      }
      case 'language': {
        const l = LANGS.find((x) => x[0] === m.code);
        if (!l) return;
        await cfg.update('language', l[0], vscode.ConfigurationTarget.Global);
        needsRestart = await switchMenus(l);
        panel && panel.webview.postMessage({ type: 'menus', restart: needsRestart });
        return;
      }
      case 'action':
        if (m.id === 'setup') return vscode.commands.executeCommand('glazecode.setupAI');
        if (m.id === 'chat') return vscode.commands.executeCommand('glazecode.openChat');
        if (m.id === 'agents') return vscode.commands.executeCommand('glazecode.manageAgents');
        if (m.id === 'log') return vscode.commands.executeCommand('glazecode.openLog');
        if (m.id === 'try' && hooks.prefill) return hooks.prefill(String(m.text || '').slice(0, 500));
        return;
      case 'finish':
        await context.globalState.update(DONE_KEY, true);
        if (m.restart && needsRestart) return relaunch();
        if (panel) panel.dispose();
        if (hooks.afterFinish && !m.tried) hooks.afterFinish();
        return;
    }
  });
}

/** Editor menus: install the language pack and set the locale for the next start. */
async function switchMenus(l) {
  const [, , , pack, locale] = l;
  const current = String(vscode.env.language || 'en').toLowerCase();
  if (current === locale) return false;
  try {
    if (pack && !vscode.extensions.getExtension(pack)) await vscode.commands.executeCommand('workbench.extensions.installExtension', pack);
    writeLocale(locale);
    return true;
  } catch (e) {
    vscode.window.showWarningMessage(`Couldn't download the ${l[2]} menus: ${String(e.message || e).split('\n')[0]}. Glazecode and the AI still use ${l[1]}.`);
    return false;
  }
}

function argvPath() {
  if (process.env.VSCODE_PORTABLE) return path.join(process.env.VSCODE_PORTABLE, 'argv.json');
  let folder = '.glazecode';
  try { folder = require(path.join(vscode.env.appRoot, 'product.json')).dataFolderName || folder; } catch { /* dev host */ }
  return path.join(os.homedir(), folder, 'argv.json');
}

/** argv.json allows comments, so change the "locale" line in place instead of re-writing the file. */
function writeLocale(locale) {
  const file = argvPath();
  let text = '{\n}\n';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* first start: no file yet */ }
  const line = `"locale": ${JSON.stringify(String(locale))}`;
  if (/"locale"\s*:\s*"[^"]*"/.test(text)) text = text.replace(/"locale"\s*:\s*"[^"]*"/, () => line);
  else {
    const body = text.slice(text.indexOf('{') + 1, text.lastIndexOf('}')).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const at = text.indexOf('{') + 1; // the line goes right after the opening brace
    text = text.slice(0, at) + (body.trim() ? `\n\t${line},` : `\n\t${line}`) + text.slice(at);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/**
 * Runs a program 2 seconds from now, from a small helper that outlives this window. The helper is
 * Glazecode's own runtime in Node mode, so no shell is involved.
 */
const LATER = "const e = { ...process.env }; delete e.ELECTRON_RUN_AS_NODE; setTimeout(() => require('child_process').spawn(process.argv[1], JSON.parse(process.argv[2]), { detached: true, stdio: 'ignore', env: e }).unref(), 2000);";
function later(runtime, program, args) {
  spawn(runtime, ['-e', LATER, program, JSON.stringify(args)], { detached: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).unref();
}

/** Start a fresh Glazecode once this one has closed, then close this one. */
function relaunch() {
  const exe = process.execPath;
  if (process.platform === 'win32' && /\.exe$/i.test(exe)) {
    spawn('cmd.exe', ['/d', '/c', `ping -n 3 127.0.0.1 >nul & start "" "${exe}"`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (process.platform === 'darwin' && exe.includes('.app/')) {
    later(exe, '/usr/bin/open', ['-n', exe.slice(0, exe.indexOf('.app/') + 4)]);
  } else if (process.platform === 'linux') {
    later(exe, exe, []);
  }
  setTimeout(() => vscode.commands.executeCommand('workbench.action.quit'), 300);
}

function html(webview, media) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const uri = (f) => webview.asWebviewUri(vscode.Uri.joinPath(media, f));
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('welcome.css')}">
</head><body><div id="app"></div>
<script nonce="${nonce}" src="${uri('welcome-i18n.js')}"></script>
<script nonce="${nonce}" src="${uri('welcome.js')}"></script>
</body></html>`;
}

module.exports = { maybeShow, show, answerLanguage, LANGS, writeLocale, argvPath };
