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
// free tier). A ChatGPT plan can be used instead through Sign in with ChatGPT (chatgpt.js).
const CLOUD = [
  { id: 'openrouter', name: 'OpenRouter', mark: 'OR', color: '#6467f2', apiType: 'openai', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys', note: 'Free: Glazecode always uses the best free model and switches by itself when one is busy. About 50 messages a day. No card needed. Free models may keep or learn from what you send.', prefer: [/qwen.*coder/i, /claude.*sonnet/i, /deepseek/i] },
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

// Apple Silicon has no graphics memory of its own: by default macOS lets the graphics use about
// two thirds of the shared memory, three quarters on Macs with more than 36 GB.
function appleGpuMemory(ram) {
  return ram * (ram > 36 ? 0.75 : 2 / 3);
}

async function detectGpus() {
  const gpus = [];
  if (process.platform === 'darwin') {
    // hw.optional.arm64 is 1 on Apple Silicon, even when this copy runs as Intel code under Rosetta
    if ((await run('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'])).trim() === '1') {
      const chip = (await run('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string'])).trim() || 'Apple Silicon';
      gpus.push({ name: `${chip} graphics`, vram: appleGpuMemory(os.totalmem() / GB), kind: 'apple', shared: true });
    }
    return gpus;
  }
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
  // the folder may not exist yet: measure the nearest one that does
  for (let d = dir; d; d = path.dirname(d) === d ? '' : path.dirname(d)) {
    if (!fs.existsSync(d)) continue;
    try { const s = await fs.promises.statfs(d); return (s.bavail * s.bsize) / GB; } catch { return null; }
  }
  return null;
}

// ---------- where Ollama keeps its models ----------

const DEFAULT_MODELS = path.join(os.homedir(), '.ollama', 'models');

/** Ollama reads OLLAMA_MODELS from the user's environment. Read it from Windows, not from our own (older) copy. */
async function modelsDir() {
  if (process.platform !== 'win32') return process.env.OLLAMA_MODELS || DEFAULT_MODELS;
  const v = (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetEnvironmentVariable('OLLAMA_MODELS','User')"])).trim();
  return v || process.env.OLLAMA_MODELS || DEFAULT_MODELS;
}

/** Drives that could hold models, with free space in GB, most free first. */
async function drives() {
  const out = [];
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${letter}:\\`;
    if (!fs.existsSync(root)) continue;
    try {
      const st = await fs.promises.statfs(root);
      const free = (st.bavail * st.bsize) / GB, size = (st.blocks * st.bsize) / GB;
      if (size > 1) out.push({ root, free, size });
    } catch { /* drive not ready, e.g. an empty card reader */ }
  }
  return out.sort((a, b) => b.free - a.free);
}

/** Size of everything under a folder, in bytes. */
function folderSize(dir) {
  let n = 0;
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else try { n += fs.statSync(p).size; } catch { /* gone */ } } };
  try { walk(dir); } catch { /* missing */ }
  return n;
}

async function stopOllama() {
  await Promise.all(['ollama app.exe', 'ollama.exe'].map((im) => run('taskkill.exe', ['/IM', im, '/F'], 10000)));
  await new Promise((r) => setTimeout(r, 1500)); // let Windows release its files
}

/**
 * Keep Ollama's models in another folder: stop Ollama, move the downloaded models there (if asked),
 * save OLLAMA_MODELS for the user and start Ollama again. `progress(text, fraction)` reports along the way.
 */
async function moveModels(target, { move = true } = {}, progress = () => {}) {
  target = path.resolve(target);
  const from = path.resolve(await modelsDir());
  if (target.toLowerCase() === from.toLowerCase()) return { moved: 0 };
  const inside = (a, b) => { const r = path.relative(b, a); return r && !r.startsWith('..') && !path.isAbsolute(r); };
  if (inside(target, from) || inside(from, target)) throw new Error('Pick a folder that is not inside the current models folder (or the other way round).');
  const bytes = move && fs.existsSync(from) ? folderSize(from) : 0;
  const free = await freeDisk(target);
  if (free != null && bytes / GB > free - 1) throw new Error(`That drive has ${free.toFixed(1)} GB free, but the models need ${(bytes / GB).toFixed(1)} GB.`);
  fs.mkdirSync(target, { recursive: true });
  const probe = path.join(target, '.glazecode-write-test');
  try { fs.writeFileSync(probe, 'ok'); fs.rmSync(probe); } catch { throw new Error(`Glazecode can't write to ${target}. Pick another folder.`); }

  const before = (await status()).models.map((m) => m.id).sort();
  progress('Stopping Ollama…', 0);
  await stopOllama();
  let copied = 0;
  try {
    if (bytes) {
      // copy file by file so we can show progress; the old copy is removed only after everything arrived
      const files = [];
      const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
      walk(from);
      for (const file of files) {
        const dest = path.join(target, path.relative(from, file));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        await fs.promises.copyFile(file, dest);
        copied += fs.statSync(file).size;
        progress(`Moving models… ${(copied / GB).toFixed(1)} of ${(bytes / GB).toFixed(1)} GB`, copied / bytes);
      }
      if (folderSize(target) < bytes) throw new Error('Not every model file arrived in the new folder, so nothing was changed.');
    }
    const quoted = target.replace(/'/g, "''");
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Environment]::SetEnvironmentVariable('OLLAMA_MODELS','${quoted}','User')`]);
    if ((await modelsDir()).toLowerCase() !== target.toLowerCase()) throw new Error('Windows didn\'t save the new models folder.');
  } catch (e) {
    await start(); // back to how it was
    throw e;
  }
  progress('Starting Ollama…', 1);
  await start();
  const after = (await status()).models.map((m) => m.id).sort();
  const missing = move ? before.filter((m) => !after.includes(m)) : [];
  if (bytes && !missing.length) fs.rmSync(from, { recursive: true, force: true });
  return { moved: bytes, models: after.length, missing };
}

/** What this PC has: memory, processor, graphics, free disk (all in GB). */
async function detect() {
  const cpus = os.cpus() || [];
  const gpus = await detectGpus();
  const usable = gpus.filter((g) => g.kind === 'nvidia' || g.kind === 'amd' || g.kind === 'apple').sort((a, b) => b.vram - a.vram)[0] || null;
  return {
    ram: os.totalmem() / GB,
    freeRam: os.freemem() / GB,
    cores: cpus.length,
    cpu: (cpus[0] && cpus[0].model || '').replace(/\s+/g, ' ').trim(),
    gpus,
    gpu: usable ? { name: usable.name, vram: usable.vram, shared: !!usable.shared } : null,
    gpuNote: usable ? '' : (gpus.find((g) => g.kind === 'unsupported' || g.kind === 'other') ? `${gpus.find((g) => g.kind === 'unsupported' || g.kind === 'other').name} can't be used by Ollama to speed up AI, so models run on the processor.` : 'No graphics card that can speed up AI, so models run on the processor.'),
    disk: await freeDisk(await modelsDir()),
    modelsDir: await modelsDir(),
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
  // A Mac's graphics and processor share one memory, so a model can't sit partly in each.
  const shared = !!(hw.gpu && hw.gpu.shared);
  const ramBudget = hw.ram * 0.45; // leave the rest for the system, the browser and Glazecode itself
  const models = CATALOG.map((m) => {
    let rating;
    let why;
    if (hw.disk != null && hw.disk < m.download + 2) { rating = 'nodisk'; why = `needs ${m.download + 2} GB free disk space`; }
    else if (vram >= m.mem + 1) { rating = 'great'; why = 'runs on your graphics card: fast, and your PC stays responsive'; }
    else if (!shared && vram >= m.mem * 0.6 && m.mem <= vram + ramBudget) { rating = m.params <= 7 ? 'ok' : 'slow'; why = 'runs partly on your graphics card'; }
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
  // apps started from the Dock or a menu often have a short PATH: look in the usual places too
  const usual = process.platform === 'darwin'
    ? ['/Applications/Ollama.app/Contents/Resources/ollama', path.join(os.homedir(), 'Applications/Ollama.app/Contents/Resources/ollama'), '/opt/homebrew/bin/ollama', '/usr/local/bin/ollama']
    : process.platform === 'linux' ? ['/usr/local/bin/ollama', '/usr/bin/ollama', path.join(os.homedir(), '.local/bin/ollama')] : [];
  for (const p of usual) if (fs.existsSync(p)) return p;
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
  // Ollama reads OLLAMA_MODELS when it starts; pass the saved folder in case it changed after Glazecode started
  const env = { ...process.env, OLLAMA_MODELS: await modelsDir() };
  const child = fs.existsSync(tray)
    ? spawn(tray, [], { detached: true, stdio: 'ignore', windowsHide: true, env })
    : spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true, env });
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
  if (process.platform !== 'win32') throw new Error(process.platform === 'darwin' ? 'Get Ollama for Mac from ollama.com/download, open it once, then come back here.' : 'Install Ollama with: curl -fsSL https://ollama.com/install.sh | sh (see ollama.com/download), then come back here.');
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

module.exports = { appleGpuMemory, CATALOG, CLOUD, sortModels, OLLAMA, INSTALLER_URL, gpuKind, detect, recommend, status, start, install, pull, tune, connectSettings, modelsDir, drives, moveModels, DEFAULT_MODELS };
