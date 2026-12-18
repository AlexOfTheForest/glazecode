// Glazecode built-in extension: AI features, home screen and theme.
// Everything here is plain JavaScript with zero dependencies so anyone can audit it.
const vscode = require('vscode');
const log = require('./log');
const providers = require('./providers');
const settingsPage = require('./settings');
const setup = require('./setup');
const status = require('./status');
const inlineEdit = require('./inlineEdit');
const home = require('./home');
const welcome = require('./welcome');
const { GitHubView } = require('./github');
const updater = require('./updater');
const preview = require('./preview');
const agent = require('./agent');
const devserver = require('./devserver');
const save = require('./save');
const project = require('./project');
const { ChatViewProvider } = require('./chat');
const connections = require('./connections');
const extensions = require('./extensions');
const extapi = require('./extapi');
const stats = require('./stats');
const website = require('./website');
const { AutocompleteProvider } = require('./autocomplete');

function activate(context) {
  log.init(context);
  providers.init(context);
  require('./semantic').init(context);
  connections.init(context);
  connections.rememberCurrent(context.globalState);
  inlineEdit.register(context);
  preview.register(context);
  agent.register(context);
  devserver.register(context);
  require('./runner').register(context);
  stats.init(context);
  website.onRepair((hits) => { for (const h of hits) stats.count(`repair.${h}`); });
  save.register(context);

  project.register(context);
  const chat = new ChatViewProvider(context);
  context.subscriptions.push(vscode.window.onDidChangeVisibleTextEditors(() => chat.root()));
  setTimeout(() => project.setRoot(chat.root()), 1500);
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('glazecode.chat', chat, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider('glazecode.github', new GitHubView(context, () => chat.root())),
    vscode.languages.registerInlineCompletionItemProvider({ pattern: '**' }, new AutocompleteProvider()),
  );

  reg('glazecode.configureModel', () => setup.configureModel());
  reg('glazecode.setApiKey', () => setup.setApiKey());
  reg('glazecode.openChat', () => chat.reveal());
  reg('glazecode.newChat', () => chat.clear());
  reg('glazecode.chatHistory', () => chat.showChats());
  reg('glazecode.openSettings', () => settingsPage.show(context));
  reg('glazecode.setupAI', () => settingsPage.show(context, 'setup'));
  reg('glazecode.signInChatGPT', () => settingsPage.signInChatGPT(context));
  reg('glazecode.connectCopilot', () => settingsPage.connectCopilot(context));
  const firstRun = { prefill: (text) => chat.prefill(text), afterFinish: () => home.maybeShowOnStartup(context) };
  reg('glazecode.github', () => vscode.commands.executeCommand('glazecode.github.focus'));
  reg('glazecode.welcome', () => welcome.show(context, firstRun));
  reg('glazecode.manageAgents', () => settingsPage.show(context, 'agents'));
  reg('glazecode.compactChat', () => chat.compact(''));
  reg('glazecode.runProgram', () => chat.runProgram(null));
  reg('glazecode.editRules', () => chat.editRules());
  reg('glazecode.restorePoint', () => chat.showRestore());
  reg('glazecode.projectMemory', () => chat.showMemory());
  reg('glazecode.deepThinking', () => chat.toggleDeep());
  reg('glazecode.indexProject', () => chat.indexProject());
  reg('glazecode.newExtension', () => extensions.newExtension());
  reg('glazecode.installMyExtension', () => extensions.installOwn());
  reg('glazecode.findExtensions', () => extensions.findOthers());
  reg('glazecode.inlineEdit', () => inlineEdit.run());
  reg('glazecode.acceptEdit', () => inlineEdit.accept());
  reg('glazecode.rejectEdit', () => inlineEdit.reject());
  reg('glazecode.openLog', () => log.show());
  reg('glazecode.openLogFile', () => log.openFile());
  reg('glazecode.menu', () => status.menu());
  reg('glazecode.home', () => home.show(context));
  reg('glazecode.checkForUpdates', () => updater.check(true));
  reg('glazecode.installUpdate', () => updater.install());
  reg('glazecode.openReleaseNotes', () => updater.openReleaseNotes());
  reg('glazecode.toggleAutocomplete', async () => {
    const cfg = vscode.workspace.getConfiguration('glazecode');
    const next = !cfg.get('autocomplete.enabled', true);
    await cfg.update('autocomplete.enabled', next, vscode.ConfigurationTarget.Global);
    vscode.window.setStatusBarMessage(`Glazecode autocomplete ${next ? 'on' : 'off'}`, 2500);
  });

  status.init(context);
  updater.init(context);
  setup.applyLookOnce(context).then(() => {
    // First start: language and tour. Home comes after it, or right away on later starts.
    if (!welcome.maybeShow(context, firstRun)) home.maybeShowOnStartup(context);
  });

  // what other extensions get from activate()
  return extapi.create({ prefill: (t) => chat.prefill(t), send: (t) => chat.send(t), root: () => chat.root() });
}

function deactivate() { return require('./copilot').stop(); }

module.exports = { activate, deactivate };
