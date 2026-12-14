// Status bar item: always shows which model is connected and how many requests were sent.
const vscode = require('vscode');
const log = require('./log');
const providers = require('./providers');

let item;

function init(context) {
  item = vscode.window.createStatusBarItem('glazecode.status', vscode.StatusBarAlignment.Right, 1000);
  item.name = 'Glazecode AI';
  item.command = 'glazecode.menu';
  context.subscriptions.push(
    item,
    log.onDidChange(update),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('glazecode') && update()),
  );
  update();
  item.show();
}

function host(url) {
  try { return new URL(url).host; } catch { return url; }
}

function update() {
  const c = providers.config();
  const ac = vscode.workspace.getConfiguration('glazecode').get('autocomplete.enabled', true);
  if (!c.chatModel) {
    item.text = '$(plug) Connect model';
    item.tooltip = 'No AI model connected. Click to set one up: on this PC or in the cloud.';
    item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    item.command = 'glazecode.setupAI';
    return;
  }
  item.backgroundColor = undefined;
  item.command = 'glazecode.menu';
  item.text = `$(eye) ${c.chatModel}${ac ? '' : ' $(circle-slash)'}  ${log.count()}`;
  const md = new vscode.MarkdownString(
    `**Glazecode AI**\n\n` +
    `Endpoint: \`${host(c.baseUrl)}\` (${c.apiType})\n\n` +
    `Chat model: \`${c.chatModel}\`\n\n` +
    `Autocomplete: ${ac ? `\`${c.autocompleteModel}\`` : 'off'}\n\n` +
    `Requests sent this session: **${log.count()}**. All of them are in the traffic log.`,
  );
  item.tooltip = md;
}

async function menu() {
  const ac = vscode.workspace.getConfiguration('glazecode').get('autocomplete.enabled', true);
  const pick = await vscode.window.showQuickPick([
    { label: '$(comment-discussion) Open chat', cmd: 'glazecode.openChat', description: 'Ctrl+L' },
    { label: '$(plug) Connect / switch model…', cmd: 'glazecode.configureModel' },
    { label: `$(${ac ? 'circle-slash' : 'check'}) ${ac ? 'Turn off' : 'Turn on'} autocomplete`, cmd: 'glazecode.toggleAutocomplete' },
    { label: '$(eye) Show AI traffic log', cmd: 'glazecode.openLog' },
    { label: '$(json) Open traffic log file', cmd: 'glazecode.openLogFile' },
    { label: '$(key) Set API key…', cmd: 'glazecode.setApiKey' },
    { label: '$(sync) Check for updates…', cmd: 'glazecode.checkForUpdates' },
    { label: '$(settings-gear) Glazecode settings', cmd: 'glazecode.openSettings', description: 'Ctrl+Alt+,' },
  ], { title: 'Glazecode AI' });
  if (pick) vscode.commands.executeCommand(pick.cmd, ...(pick.args || []));
}

module.exports = { init, update, menu };
