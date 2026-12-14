// "Run AI on this PC": check the hardware, suggest a coding model that runs well without slowing the PC
// down, then install Ollama, download the model and connect Glazecode to it.
// Everything here talks only to this PC (127.0.0.1) and, when the user clicks Download, to ollama.com.
'use strict';

const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const ICONS = require('./brandicons');

const OLLAMA = process.env.GLAZECODE_TEST_OLLAMA || 'http://127.0.0.1:11434'; // the env var is only for build/check.js
const INSTALLER_URL = 'https://ollama.com/download/OllamaSetup.exe';
const GB = 1024 ** 3;

// Coding models from the Ollama library. download = size on disk (GB), mem = memory needed to run (GB).
const CATALOG = [
  { id: 'qwen2.5-coder:1.5b', name: 'Qwen2.5 Coder 1.5B', params: 1.5, download: 1.0, mem: 2.2, good: 'Very fast. Small pages and quick fixes.' },
  { id: 'qwen2.5-coder:3b', name: 'Qwen2.5 Coder 3B', params: 3, download: 1.9, mem: 3.4, good: 'Fast. Simple websites and small apps.' },
  { id: 'qwen2.5-coder:7b', name: 'Qwen2.5 Coder 7B', params: 7, download: 4.7, mem: 6.2, good: 'The all-rounder: websites, React apps, bug fixes.' },
  { id: 'qwen2.5-coder:14b', name: 'Qwen2.5 Coder 14B', params: 14, download: 9.0, mem: 11, good: 'Noticeably better code. Needs a strong PC.' },
  { id: 'qwen2.5-coder:32b', name: 'Qwen2.5 Coder 32B', params: 32, download: 20, mem: 22, good: 'Best quality. Needs a big graphics card.' },
];

// Cloud providers for PCs that are too weak to run a model well. All are pay-per-use APIs (several have a
// free tier); an app subscription such as ChatGPT Plus or Claude Pro does not include API access.
const CLOUD = [
  { id: 'openrouter', name: 'OpenRouter', mark: 'OR', color: '#6467f2', apiType: 'openai', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys', note: 'One key for hundreds of models, including free ones.', prefer: [/qwen.*coder/i, /claude.*sonnet/i, /deepseek/i] },
  { id: 'anthropic', name: 'Anthropic (Claude)', mark: 'A', color: '#d97757', apiType: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', keyUrl: 'https://console.anthropic.com/settings/keys', note: 'Claude models, very strong at code. Pay per use.', prefer: [/sonnet/i, /opus/i] },
  { id: 'openai', name: 'OpenAI', mark: 'AI', color: '#10a37f', apiType: 'openai', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys', note: 'GPT models. Pay per use.', prefer: [/^gpt-5/i, /^gpt-4\.1/i, /^gpt-4o/i] },
  { id: 'gemini', name: 'Google Gemini', mark: 'G', color: '#4c8df6', apiType: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyUrl: 'https://aistudio.google.com/apikey', note: 'Has a free tier with daily limits.', prefer: [/gemini.*pro/i, /gemini.*flash/i] },
  { id: 'xai', name: 'xAI (Grok)', mark: 'X', color: '#0b0b0b', apiType: 'openai', baseUrl: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai', note: 'Grok models from xAI. Pay per use.', prefer: [/grok.*code/i, /grok-4/i, /grok/i] },
  { id: 'groq', name: 'Groq', mark: 'GQ', color: '#f55036', apiType: 'openai', baseUrl: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com/keys', note: 'Not Grok: a fast host for open models. Free tier with limits.', prefer: [/qwen.*coder/i, /llama.*70b/i] },
  { id: 'mistral', name: 'Mistral', mark: 'M', color: '#fa7000', apiType: 'openai', baseUrl: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys', note: 'Codestral and Mistral models. Free tier with limits.', prefer: [/codestral/i, /mistral-large/i] },
  { id: 'github', name: 'GitHub Models', mark: 'GH', color: '#24292f', apiType: 'openai', baseUrl: 'https://models.github.ai/inference', keyUrl: 'https://github.com/settings/personal-access-tokens/new', note: 'Free with a GitHub account, with daily limits. Copilot plans get higher limits. On the token page, allow "Models" (read).', prefer: [/^openai\/gpt-4\.1$/i, /^openai\/gpt-4o$/i, /deepseek-v3/i, /codestral/i, /gpt/i] },
  { id: 'deepseek', name: 'DeepSeek', mark: 'DS', color: '#4d6bfe', apiType: 'openai', baseUrl: 'https://api.deepseek.com/v1', keyUrl: 'https://platform.deepseek.com/api_keys', note: 'Strong at code and inexpensive. Pay per use.', prefer: [/deepseek-chat/i, /coder/i] },
];

for (const p of CLOUD) p.icon = ICONS[p.id] || ''; // providers without a mark keep their letters

/** Model ids sorted with the provider's suggested ones first. */
function sortModels(provider, ids) {
  const score = (id) => { const i = provider.prefer.findIndex((r) => r.test(id)); return i < 0 ? 99 : i; };
  return ids.slice().sort((a, b) => score(a) - score(b) || a.localeCompare(b));
}

// ---------- hardware ----------

/** Graphics cards that only share system memory, or that Ollama can't use to speed things up. */
function gpuKind(name) {
  const n = String(name || '');
  if (/nvidia|geforce|rtx|gtx|quadro|tesla/i.test(n)) return /gtx\s?[67]\d\d\b|gt\s?\d{3}\b/i.test(n) ? 'unsupported' : 'nvidia';
  // Ollama's AMD support on Windows: RX 6800 and newer, RX 7000/9000, Vega 56/64, Radeon PRO W6800+/W7000.
  if (/\brx\s?(6[89]\d\d|7\d{3}|9\d{3})\b|vega\s?(56|64)\b|pro\s?w(6[89]\d\d|7\d{3})\b/i.test(n)) return 'amd';
  if (/radeon\s*(rx|r9|r7|pro|vii)|\brx\s?\d{3,4}\b/i.test(n)) return 'unsupported'; // e.g. RX 570/580, RX 5700, RX 6600
  if (/\barc\b/i.test(n) && /intel/i.test(n)) return 'other'; // Intel Arc: not accelerated by Ollama on Windows yet
  return 'integrated'; // Intel UHD/Iris, "AMD Radeon(TM) Graphics", virtual/remote display adapters
}

function run(file, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

const GPU_PS = `$ErrorActionPreference='SilentlyContinue'
$k='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'
$out=@()
Get-ChildItem $k | ForEach-Object { $p = Get-ItemProperty $_.PSPath
  if ($p.DriverDesc) { $m = $p.'HardwareInformation.qwMemorySize'
    if (-not $m) { $m = $p.'HardwareInformation.MemorySize'; if ($m -is [byte[]]) { $m = [BitConverter]::ToUInt32($m, 0) } }
    $out += [pscustomobject]@{ name = [string]$p.DriverDesc; vram = [double]$m } } }
ConvertTo-Json -Compress -InputObject @($out)`;

async function detectGpus() {
  const gpus = [];
  // NVIDIA reports exact memory through nvidia-smi.
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  for (const line of smi.split('\n')) {
    const m = line.match(/^(.+?),\s*(\d+)/);
    if (m) gpus.push({ name: m[1].trim(), vram: Number(m[2]) / 1024, kind: 'nvidia' });
  }
  if (process.platform === 'win32') {
    const raw = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', GPU_PS]);
    let list = [];
    try { list = JSON.parse(raw.trim() || '[]'); } catch { /* ignore */ }
    for (const g of Array.isArray(list) ? list : [list]) {
      if (!g || !g.name || gpus.some((x) => x.name === g.name)) continue;
      gpus.push({ name: g.name, vram: (Number(g.vram) || 0) / GB, kind: gpuKind(g.name) });
    }
  }
  return gpus;
}

async function freeDisk(dir) {
  try { const s = await fs.promises.statfs(dir); return (s.bavail * s.bsize) / GB; } catch { return null; }
}

/** What this PC has: memory, processor, graphics, free disk (all in GB). */
async function detect() {
  const cpus = os.cpus() || [];
  const gpus = await detectGpus();
  const usable = gpus.filter((g) => g.kind === 'nvidia' || g.kind === 'amd').sort((a, b) => b.vram - a.vram)[0] || null;
  return {
    ram: os.totalmem() / GB,
    freeRam: os.freemem() / GB,
    cores: cpus.length,
    cpu: (cpus[0] && cpus[0].model || '').replace(/\s+/g, ' ').trim(),
    gpus,
    gpu: usable ? { name: usable.name, vram: usable.vram } : null,
    gpuNote: usable ? '' : (gpus.find((g) => g.kind === 'unsupported' || g.kind === 'other') ? `${gpus.find((g) => g.kind === 'unsupported' || g.kind === 'other').name} can't be used by Ollama to speed up AI, so models run on the processor.` : 'No graphics card that can speed up AI, so models run on the processor.'),
    disk: await freeDisk(os.homedir()),
  };
}

// ---------- recommendation ----------

/**
 * How well each model runs on this PC, and which one to pick.
 * rating: great (runs on the graphics card), ok (runs fine on the processor), slow (works, but slowly),
 *         toobig (would make the PC sluggish), nodisk (not enough free space).
 */
function recommend(hw) {
  const vram = hw.gpu ? hw.gpu.vram : 0;
  const ramBudget = hw.ram * 0.45; // leave the rest for Windows, the browser and Glazecode itself
  const models = CATALOG.map((m) => {
    let rating;
    let why;
    if (hw.disk != null && hw.disk < m.download + 2) { rating = 'nodisk'; why = `needs ${m.download + 2} GB free disk space`; }
    else if (vram >= m.mem + 1) { rating = 'great'; why = 'runs on your graphics card: fast, and your PC stays responsive'; }
    else if (vram >= m.mem * 0.6 && m.mem <= vram + ramBudget) { rating = m.params <= 7 ? 'ok' : 'slow'; why = 'runs partly on your graphics card'; }
    else if (m.mem <= ramBudget) {
      rating = m.params <= 3 ? 'ok' : 'slow'; // on a processor, 7B+ models write a whole page in minutes, not seconds
      why = rating === 'ok' ? 'runs on your processor at a comfortable speed' : 'runs on your processor, but answers come slowly';
    } else { rating = 'toobig'; why = `needs about ${m.mem} GB of memory, too much for this PC`; }
    return { ...m, rating, why };
  });
  const pick = (r) => models.filter((m) => m.rating === r).pop();
  const best = pick('great') || pick('ok') || models.find((m) => m.rating === 'slow') || null;
  if (best) best.recommended = true;
  const fast = best && best.rating === 'great';
  // The honest summary shown at the top: strong = runs well locally, basic = small models only,
  // weak = local AI would be slow or make the PC sluggish, so a cloud model is the better choice.
  const verdict = fast ? 'strong' : best && best.rating === 'ok' ? 'basic' : 'weak';
  return {
    models,
    verdict,
    recommended: best ? best.id : null,
    // A big context window costs memory; give more only when the model sits on the graphics card with room to spare.
    numCtx: fast ? 16384 : 8192,
    // Autocomplete asks the model after every pause in typing: only worth it when the model is fast.
    autocomplete: fast,
  };
}

// ---------- Ollama ----------

async function api(p, opts = {}) {
  const res = await fetch(OLLAMA + p, { ...opts, signal: opts.signal || AbortSignal.timeout(opts.timeout || 4000) });
  if (!res.ok) throw new Error(`Ollama answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

/** Is Ollama running, which version, and which models are already downloaded? */
async function status() {
  try {
    const v = await (await api('/api/version')).json();
    let models = [];
    try { models = ((await (await api('/api/tags')).json()).models || []).map((m) => ({ id: m.name, size: m.size / GB })); } catch { /* ignore */ }
    return { running: true, version: v.version, models, exe: findExe() };
  } catch {
    return { running: false, models: [], exe: findExe() };
  }
}

function findExe() {
  const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe') : null;
  if (local && fs.existsSync(local)) return local;
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const p = path.join(dir, process.platform === 'win32' ? 'ollama.exe' : 'ollama');
    if (dir && fs.existsSync(p)) return p;
  }
  return null;
}

async function waitForServer(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if ((await status()).running) return true;
    await new Promise((r) => setTimeout(r, 800));
  }
  return false;
}

/** Start Ollama if it is installed but not running. */
async function start() {
  if ((await status()).running) return true;
  const exe = findExe();
  if (!exe) return false;
  const tray = path.join(path.dirname(exe), 'ollama app.exe');
  const child = fs.existsSync(tray)
    ? spawn(tray, [], { detached: true, stdio: 'ignore', windowsHide: true })
    : spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
  return waitForServer(30000);
}

/** Download a file with progress. */
async function download(url, dest, onProgress, signal) {
  const res = await fetch(url, { signal, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dest);
  let done = 0;
  try {
    for await (const chunk of res.body) {
      done += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      onProgress(done, total);
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
}

/** The installer must carry a valid Windows signature from Ollama, or it is deleted and not run. */
async function checkSignature(file) {
  const ps = `$s = Get-AuthenticodeSignature -LiteralPath $env:GC_FILE; "$($s.Status)|$($s.SignerCertificate.Subject)"`;
  const out = await new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
    { env: { ...process.env, GC_FILE: file }, windowsHide: true, timeout: 30000 }, (e, so) => resolve(e ? '' : String(so).trim())));
  const [st, subject = ''] = out.split('|');
  return { ok: st === 'Valid' && /ollama/i.test(subject), status: st || 'unknown', subject };
}

/** Download the official Ollama installer, verify its signature and install it for this Windows user. */
async function install(onProgress, signal) {
  if (process.platform !== 'win32') throw new Error('Automatic install is only available on Windows. Get Ollama from ollama.com.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glazecode-ollama-'));
  const file = path.join(dir, 'OllamaSetup.exe');
  try {
    await download(INSTALLER_URL, file, (d, t) => onProgress({ stage: 'installer', done: d, total: t }), signal);
    onProgress({ stage: 'verify' });
    const sig = await checkSignature(file);
    if (!sig.ok) throw new Error(`The downloaded installer is not signed by Ollama (signature: ${sig.status}). It was deleted and not run.`);
    onProgress({ stage: 'install' });
    await new Promise((resolve, reject) => {
      execFile(file, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-'], { windowsHide: true, timeout: 10 * 60000 }, (e) => (e ? reject(new Error(`The Ollama installer failed: ${e.message}`)) : resolve()));
    });
  } finally {
    fs.rm(dir, { recursive: true, force: true }, () => {});
  }
  onProgress({ stage: 'start' });
  if (!(await start())) throw new Error('Ollama was installed but did not start. Open "Ollama" from the Start menu, then click Download & connect again.');
}

/** Download a model with progress (Ollama skips parts it already has). */
async function pull(model, onProgress, signal) {
  const res = await fetch(OLLAMA + '/api/pull', { method: 'POST', body: JSON.stringify({ model, stream: true }), signal });
  if (!res.ok || !res.body) throw new Error(`Ollama couldn't download ${model}: HTTP ${res.status}`);
  const layers = new Map();
  let buf = '';
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.error) throw new Error(`Ollama: ${m.error}`);
      if (m.digest && m.total) layers.set(m.digest, { total: m.total, done: m.completed || 0 });
      let total = 0;
      let done = 0;
      for (const l of layers.values()) { total += l.total; done += l.done; }
      if (m.status === 'success') { onProgress({ stage: 'model', status: m.status, done: total, total }); return true; }
      onProgress({ stage: 'model', status: m.status, done, total });
    }
  }
  return true;
}

/** A copy of the model with a larger context window, so the AI sees enough of the project. */
async function tune(base, numCtx) {
  const name = `glazecode-${base.replace(/[:/]/g, '-')}:${Math.round(numCtx / 1024)}k`;
  try {
    await api('/api/create', { method: 'POST', body: JSON.stringify({ model: name, from: base, parameters: { num_ctx: numCtx }, stream: false }), timeout: 120000 });
    return name;
  } catch {
    return base; // older Ollama: use the model as it is
  }
}

/** Settings that point Glazecode at the local model. */
function connectSettings(model, plan) {
  return {
    apiType: 'openai',
    baseUrl: `${OLLAMA}/v1`,
    chatModel: model,
    maxContextChars: plan.numCtx >= 16384 ? 26000 : 13000,
    'autocomplete.enabled': plan.autocomplete,
    'autocomplete.model': '',
    'autocomplete.mode': 'fim',
  };
}

module.exports = { CATALOG, CLOUD, sortModels, OLLAMA, INSTALLER_URL, gpuKind, detect, recommend, status, start, install, pull, tune, connectSettings };
