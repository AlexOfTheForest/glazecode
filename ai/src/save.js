// Visible save buttons: one in the editor title bar (only when the file has unsaved changes)
// and "Save all (n)" in the status bar while any file is unsaved.
const vscode = require('vscode');

function register(context) {
  const item = vscode.window.createStatusBarItem('glazecode.saveAll', vscode.StatusBarAlignment.Left, 1000);
  item.name = 'Glazecode: Save all';
  item.command = 'glazecode.saveAll';
  item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');

  let timer;
  const update = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const dirty = vscode.workspace.textDocuments.filter((d) => d.isDirty && (d.uri.scheme === 'file' || d.isUntitled));
      if (!dirty.length) { item.hide(); return; }
      item.text = `$(save) Save${dirty.length > 1 ? ` all (${dirty.length})` : ''}`;
      item.tooltip = `Unsaved: ${dirty.map((d) => d.fileName.split(/[\\/]/).pop()).join(', ')}\nClick or press Ctrl+K S to save all`;
      item.show();
    }, 150);
  };

  context.subscriptions.push(
    item,
    vscode.commands.registerCommand('glazecode.save', () => vscode.commands.executeCommand('workbench.action.files.save')),
    vscode.commands.registerCommand('glazecode.saveAll', () => vscode.commands.executeCommand('workbench.action.files.saveAll')),
    vscode.workspace.onDidChangeTextDocument(update),
    vscode.workspace.onDidSaveTextDocument(update),
    vscode.workspace.onDidCloseTextDocument(update),
    vscode.workspace.onDidOpenTextDocument(update),
  );
  update();
}

module.exports = { register };
