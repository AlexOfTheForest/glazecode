// Ctrl+I: edit the selection (or insert at the cursor) with AI, review as a diff, accept or reject.
const vscode = require('vscode');
const path = require('path');
const providers = require('./providers');
const files = require('./files');

const SCHEME = 'glazecode-proposal';
const proposals = new Map();
const docChanged = new vscode.EventEmitter();
let pending = null;

const SYSTEM = [
  'You are a precise code editing engine inside a code editor.',
  'You receive a file with a marked REGION and an instruction.',
  'Reply with ONLY the new code that replaces the REGION: no explanations, no markdown fences, no line numbers.',
  'Keep the surrounding indentation style. If the REGION is empty, reply with the code to insert there.',
].join(' ');

const SYSTEM_WHOLE_FILE = [
  'You are a precise code editing engine inside a code editor.',
  'Apply the requested change to the file and reply with the COMPLETE updated file:',
  'no explanations, no markdown fences. Keep everything that should not change exactly as it is.',
].join(' ');

function register(context) {
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      onDidChange: docChanged.event,
      provideTextDocumentContent: (uri) => proposals.get(uri.toString()) || '',
    }),
    docChanged,
  );
}

function relPath(doc) {
  return vscode.workspace.asRelativePath(doc.uri, false) || path.basename(doc.fileName);
}

async function run() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  if (!providers.config().chatModel) {
    const p = await vscode.window.showWarningMessage('Connect an AI model first.', 'Connect model');
    if (p) vscode.commands.executeCommand('glazecode.configureModel');
    return;
  }
  const sel = editor.selection;
  const instruction = await vscode.window.showInputBox({
    title: sel.isEmpty ? 'Generate code at cursor' : `Edit ${sel.end.line - sel.start.line + 1} selected line(s)`,
    placeHolder: sel.isEmpty ? 'e.g. a function that parses ISO dates' : 'e.g. add error handling, convert to async/await…',
    ignoreFocusOut: true,
  });
  if (!instruction) return;
  // Expand a multi-line selection to whole lines so indentation stays intact.
  let range = sel;
  if (!sel.isEmpty && sel.start.line !== sel.end.line) {
    const endLine = sel.end.character === 0 ? sel.end.line - 1 : sel.end.line;
    range = new vscode.Range(sel.start.line, 0, endLine, editor.document.lineAt(endLine).text.length);
  }
  await propose(editor.document, range, instruction);
}

/** Apply a code block from chat to the active file (model merges it into the full file). */
async function applyToActiveFile(code) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) { vscode.window.showWarningMessage('Open the file you want to apply the code to.'); return; }
  const doc = editor.document;
  const full = new vscode.Range(0, 0, doc.lineCount - 1, doc.lineAt(doc.lineCount - 1).text.length);
  await propose(doc, full, `Integrate this code into the file:\n\`\`\`\n${code}\n\`\`\``, { wholeFile: true });
}

async function propose(doc, range, instruction, { wholeFile = false } = {}) {
  const text = doc.getText();
  const start = doc.offsetAt(range.start);
  const end = doc.offsetAt(range.end);
  const before = text.slice(0, start);
  const region = text.slice(start, end);
  const after = text.slice(end);
  const maxCtx = vscode.workspace.getConfiguration('glazecode').get('maxContextChars', 24000);

  const user = wholeFile
    ? `File: ${relPath(doc)} (${doc.languageId})\n\n${text}\n\nChange to apply:\n${instruction}`
    : [
      `File: ${relPath(doc)} (${doc.languageId})`,
      '',
      before.slice(-Math.floor(maxCtx * 0.6)) + '<<<REGION>>>' + region + '<<<END REGION>>>' + after.slice(0, Math.floor(maxCtx * 0.4)),
      '',
      `Instruction: ${instruction}`,
    ].join('\n');

  const ctl = new AbortController();
  let out = '';
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Glazecode is writing', cancellable: true },
      async (progress, token) => {
        token.onCancellationRequested(() => ctl.abort());
        for await (const d of providers.streamChat({
          system: `${wholeFile ? SYSTEM_WHOLE_FILE : SYSTEM}${files.rulesPrompt((vscode.workspace.getWorkspaceFolder(doc.uri) || { uri: { fsPath: '' } }).uri.fsPath)}`,
          messages: [{ role: 'user', content: user }],
          purpose: wholeFile ? 'apply to file' : 'inline edit',
          signal: ctl.signal,
          temperature: 0.1,
        })) {
          out += d;
          progress.report({ message: `${out.split('\n').length} lines…` });
        }
      },
    );
  } catch (e) {
    if (e.plan) {
      const pick = await vscode.window.showErrorMessage(`Glazecode: ${e.message}`, ...(e.name === 'SignInNeeded' ? [e.signInLabel || 'Sign in again'] : []));
      if (pick) vscode.commands.executeCommand('glazecode.setApiKey');
    } else if (providers.isAuthError(e)) {
      const pick = await vscode.window.showErrorMessage(`Your server rejected the request (HTTP ${e.status}): it needs a valid API key.`, 'Set API key');
      if (pick) vscode.commands.executeCommand('glazecode.setApiKey');
    } else if (e.name !== 'AbortError') vscode.window.showErrorMessage(`Glazecode: ${e.message}`);
    return;
  }

  let replacement = providers.cleanCode(out);
  if (!wholeFile && region.endsWith('\n') && !replacement.endsWith('\n')) replacement += '\n';
  if (wholeFile && text.endsWith('\n') && !replacement.endsWith('\n')) replacement += '\n';
  const proposed = wholeFile ? replacement : before + replacement + after;

  if (pending) await closeProposal(pending.uri);
  const uri = vscode.Uri.from({ scheme: SCHEME, path: doc.uri.path, query: String(Date.now()) });
  proposals.set(uri.toString(), proposed);
  pending = { doc, range, replacement, version: doc.version, uri };
  await vscode.commands.executeCommand('setContext', 'glazecode.pendingEdit', true);
  await vscode.commands.executeCommand('vscode.diff', doc.uri, uri, `${path.basename(doc.fileName)} ↔ AI proposal`, { preview: true });

  const pick = await vscode.window.showInformationMessage('Review the AI change.', 'Accept (Ctrl+Enter)', 'Reject (Ctrl+Backspace)');
  if (pending && pending.uri === uri) {
    if (pick && pick.startsWith('Accept')) await accept();
    else if (pick && pick.startsWith('Reject')) await reject();
  }
}

async function closeProposal(uri) {
  proposals.delete(uri.toString());
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === uri.toString()) {
        await vscode.window.tabGroups.close(tab);
      }
    }
  }
}

async function clearPending() {
  if (!pending) return;
  const { uri } = pending;
  pending = null;
  await vscode.commands.executeCommand('setContext', 'glazecode.pendingEdit', false);
  await closeProposal(uri);
}

async function accept() {
  if (!pending) return;
  const p = pending;
  if (p.doc.version !== p.version) {
    vscode.window.showWarningMessage('The file changed after the proposal was made. Run the edit again.');
    await clearPending();
    return;
  }
  const edit = new vscode.WorkspaceEdit();
  edit.replace(p.doc.uri, p.range, p.replacement);
  await clearPending();
  await vscode.workspace.applyEdit(edit);
  await vscode.window.showTextDocument(p.doc, { preview: false });
}

async function reject() { await clearPending(); }

module.exports = { register, run, accept, reject, applyToActiveFile };
