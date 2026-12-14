// "Project" section in the Explorer: shows the folder the AI is working in when no folder is
// open in the window (new chat projects live in Documents\Glazecode Projects).
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const HIDE = new Set(['.git', '.DS_Store', 'Thumbs.db']);
let root = null;
let watcher;
const changed = new vscode.EventEmitter();

const provider = {
  onDidChangeTreeData: changed.event,
  getTreeItem: (el) => el,
  getChildren(el) {
    const dir = el ? el.resourceUri.fsPath : root;
    if (!dir) return [];
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    return entries
      .filter((e) => !HIDE.has(e.name))
      .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name))
      .map((e) => {
        const uri = vscode.Uri.file(path.join(dir, e.name));
        const item = new vscode.TreeItem(uri, e.isDirectory() ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
        if (!e.isDirectory()) item.command = { command: 'vscode.open', title: 'Open', arguments: [uri] };
        item.contextValue = e.isDirectory() ? 'folder' : 'file';
        return item;
      });
  },
};

let view;
function setRoot(dir) {
  const ws = vscode.workspace.workspaceFolders;
  const next = ws && ws.length ? null : dir || null; // a real open folder has its own Explorer
  if (next === root) return;
  root = next;
  if (watcher) { watcher.dispose(); watcher = undefined; }
  if (root) {
    let t;
    const refresh = () => { clearTimeout(t); t = setTimeout(() => changed.fire(), 200); };
    watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), '**/*'));
    watcher.onDidCreate(refresh); watcher.onDidDelete(refresh); watcher.onDidChange(refresh);
  }
  if (view) {
    view.title = root ? path.basename(root) : 'Project';
    view.description = root ? 'Glazecode project' : '';
  }
  vscode.commands.executeCommand('setContext', 'glazecode.projectOpen', !!root);
  changed.fire();
}

function register(context) {
  view = vscode.window.createTreeView('glazecode.project', { treeDataProvider: provider, showCollapseAll: true });
  context.subscriptions.push(
    view, changed,
    { dispose: () => watcher && watcher.dispose() },
    vscode.commands.registerCommand('glazecode.project.refresh', () => changed.fire()),
    vscode.commands.registerCommand('glazecode.project.openFolder', () => root && vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root))),
    vscode.commands.registerCommand('glazecode.project.reveal', () => root && vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(root))),
  );
}

module.exports = { register, setRoot, getRoot: () => root };
