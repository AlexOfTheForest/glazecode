// AI traffic log: every request Glazecode sends to a model is recorded here,
// exactly as sent (API keys redacted), together with the full response.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const SECRET_HEADERS = /^(authorization|x-api-key|api-key|proxy-authorization|cookie)$/i;

let channel;
let filePath;
let counter = 0;
const changed = new vscode.EventEmitter();

function init(context) {
  channel = vscode.window.createOutputChannel('Glazecode: Traffic');
  const dir = context.globalStorageUri.fsPath;
  fs.mkdirSync(dir, { recursive: true });
  filePath = path.join(dir, 'requests.jsonl');
  channel.appendLine('Glazecode traffic log. Every request Glazecode itself makes (to your model, and update checks) appears below, exactly as sent.');
  channel.appendLine('Glazecode has no telemetry and no servers of its own: nothing else is sent by Glazecode.');
  channel.appendLine(`Persistent copy: ${filePath}`);
  context.subscriptions.push(channel, changed);
}

function redactHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    out[k] = SECRET_HEADERS.test(k) || /key|token|secret/i.test(k) ? '***redacted***' : v;
  }
  return out;
}

function enabledFor(purpose) {
  if (purpose !== 'autocomplete') return true;
  return vscode.workspace.getConfiguration('glazecode').get('log.includeAutocomplete', true);
}

/** Record an outgoing request. Returns an entry to pass to finish(). */
function start({ purpose, method = 'POST', url, headers, body }) {
  const entry = { id: ++counter, time: new Date().toISOString(), purpose, method, url, headers: redactHeaders(headers), body, startedAt: Date.now() };
  if (enabledFor(purpose)) {
    channel.appendLine('');
    channel.appendLine(`━━━━ #${entry.id}  ${entry.time}  [${purpose}]`);
    channel.appendLine(`→ ${method} ${url}`);
    channel.appendLine(`→ headers ${JSON.stringify(entry.headers)}`);
    if (body !== undefined) channel.appendLine(`→ body\n${JSON.stringify(body, null, 2)}`);
  }
  changed.fire();
  return entry;
}

function finish(entry, { response = '', error, status } = {}) {
  const durationMs = Date.now() - entry.startedAt;
  if (enabledFor(entry.purpose)) {
    const head = error ? `✗ ${error}` : `✓ ${status || 'ok'}`;
    channel.appendLine(`← #${entry.id} ${head}  (${durationMs} ms, ${response.length} chars)`);
    if (response) channel.appendLine(`← response\n${response}`);
    if (vscode.workspace.getConfiguration('glazecode').get('log.saveToDisk', true)) {
      const { startedAt, ...rest } = entry;
      appendFile({ ...rest, durationMs, status, error, response });
    }
  }
  changed.fire();
}

function appendFile(record) {
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > MAX_FILE_BYTES) {
      fs.renameSync(filePath, filePath + '.old');
    }
    fs.appendFileSync(filePath, JSON.stringify(record) + '\n');
  } catch (e) {
    channel.appendLine(`(could not write log file: ${e.message})`);
  }
}

function show() { channel.show(true); }

async function openFile() {
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, '');
  const doc = await vscode.workspace.openTextDocument(filePath);
  await vscode.window.showTextDocument(doc, { preview: true });
}

module.exports = { init, start, finish, show, openFile, count: () => counter, onDidChange: changed.event };
