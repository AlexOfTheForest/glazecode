// "Help improve Glazecode": anonymous daily counts of which automatic repairs and checks ran,
// so the mistakes small models make most often get fixed first. Off until the user turns it on.
//
// Sent once a day: the Glazecode version, the date, and numbers next to fixed names that come from
// Glazecode's own code (like "repair.header-menu": 3). No id of any kind, no code, prompts, file or
// folder names, model names or error text. While it is off nothing is counted at all.
// PRIVACY.md says the same for users; build/check.js tests that nothing else can get in.
'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const https = require('https');

const PENDING = 'glazecode.stats.pending'; // { 'YYYY-MM-DD': { name: count } }
const ASKED = 'glazecode.stats.asked';
const NAME = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*){1,2}$/; // "repair.header-menu", "repair-loop.fixed.2"
const MAX_NAMES = 200;
const KEEP_DAYS = 14;

let ctx = null;
let url = '';
let version = '';
let timer = null;

function readProduct() {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(vscode.env.appRoot, 'product.json'), 'utf8'));
    return { url: /^https:\/\/[^\s/]+\/\S*$/.test(p.glazecodeStats || '') ? p.glazecodeStats : '', version: p.glazecodeVersion || '' };
  } catch { return { url: '', version: '' }; }
}

const day = (d = new Date()) => d.toISOString().slice(0, 10);
/** Can counts be sent from this build at all (official builds have the address)? */
const available = () => !!url;
const enabled = () => available() && vscode.workspace.getConfiguration('glazecode').get('shareCounts', false) === true;

function init(context) {
  ctx = context;
  ({ url, version } = readProduct());
  context.subscriptions.push(
    vscode.commands.registerCommand('glazecode.showSharedCounts', show),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('glazecode.shareCounts') && !enabled()) ctx.globalState.update(PENDING, undefined); // off means gone
    }),
    { dispose: () => clearInterval(timer) },
  );
  setTimeout(() => maybeAsk().catch(() => {}), 4000).unref(); // the first start: everyone chooses for themselves
  setTimeout(() => send().catch(() => {}), 60 * 1000).unref();
  timer = setInterval(() => send().catch(() => {}), 6 * 60 * 60 * 1000);
  timer.unref();
}

/** Count one event. Names that don't look like Glazecode's own are dropped, so nothing personal can slip in. */
function count(name, n = 1) {
  if (!ctx || !enabled() || !NAME.test(name) || !(n > 0)) return;
  const all = ctx.globalState.get(PENDING) || {};
  const today = all[day()] || (all[day()] = {});
  if (!(name in today) && Object.keys(today).length >= MAX_NAMES) return;
  today[name] = Math.min((today[name] || 0) + Math.round(n), 100000);
  const days = Object.keys(all).sort();
  for (const d of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) delete all[d];
  ctx.globalState.update(PENDING, all);
}

/** What one day's report looks like: exactly what goes over the network. */
const report = (d, counts) => ({ v: 1, version, day: d, counts });

/** Send the finished days (never today, which is still counting). */
async function send() {
  if (!enabled()) return;
  const all = ctx.globalState.get(PENDING) || {};
  for (const d of Object.keys(all).sort()) {
    if (d >= day()) continue;
    const ok = await post(JSON.stringify(report(d, all[d]))).catch(() => false);
    if (!ok) return; // try again later
    const now = ctx.globalState.get(PENDING) || {};
    delete now[d];
    await ctx.globalState.update(PENDING, now);
  }
}

function post(body) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 10000 }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

/** Opens what is waiting to be sent, in the form it will be sent in. */
async function show() {
  const all = (ctx && ctx.globalState.get(PENDING)) || {};
  const days = Object.keys(all).sort().map((d) => report(d, all[d]));
  const head = !available()
    ? '// This build of Glazecode cannot send counts (it has no address to send them to).'
    : enabled()
      ? `// "Help improve Glazecode" is on. Each finished day below is sent once to ${url}`
      : '// "Help improve Glazecode" is off: nothing is counted or sent.';
  const doc = await vscode.workspace.openTextDocument({ language: 'jsonc', content: `${head}\n// This is everything: no id, code, prompts, file names or model names. See PRIVACY.md.\n${JSON.stringify(days, null, 2)}\n` });
  await vscode.window.showTextDocument(doc, { preview: true });
}

/** Ask once, at the first start of a build that can send. Closing the question counts as no. */
async function maybeAsk() {
  if (!ctx || !available() || enabled() || ctx.globalState.get(ASKED)) return;
  await ctx.globalState.update(ASKED, true);
  const yes = 'Share counts';
  const what = 'What is sent?';
  const pick = await vscode.window.showInformationMessage(
    'Help make Glazecode\'s AI better? Glazecode can send daily counts of which automatic repairs and checks ran. Everything is anonymous: no id, and never your code, prompts or file names. You can turn it off any time in Settings.',
    yes, what, 'No thanks');
  if (pick === yes) await vscode.workspace.getConfiguration('glazecode').update('shareCounts', true, vscode.ConfigurationTarget.Global);
  if (pick === what) vscode.env.openExternal(vscode.Uri.parse('https://github.com/AlexOfTheForest/glazecode/blob/main/PRIVACY.md'));
}

/** "qwen2.5-coder:7b" → "7b": the size class only, never the name. */
function sizeOf(model) {
  const m = String(model || '').toLowerCase().match(/(?:^|[^a-z0-9.])(\d{1,3}(?:\.\d)?)b(?![a-z0-9])/);
  if (!m) return 'unknown';
  const n = Number(m[1]);
  return n <= 4 ? 'up-to-4b' : n <= 9 ? '7-9b' : n <= 16 ? '13-16b' : n <= 35 ? '20-35b' : 'over-35b';
}

module.exports = { init, count, send, show, maybeAsk, enabled, available, sizeOf, report, NAME };
