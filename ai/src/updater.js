// Self-updater. Checks the project's GitHub Releases, downloads the new installer,
// verifies it, then closes Glazecode, installs and reopens it. How it's installed on macOS and Linux is in selfinstall.js.
//
// Safety:
//  - Only ever downloads from the GitHub repo baked into the build (product.json → glazecodeRepo).
//  - The installer's SHA-256 must match SHA256SUMS.txt published in the same release.
//  - If the running Glazecode.exe is code-signed, the new installer must be signed by the same publisher.
//  - Every request appears in the Glazecode traffic log. Turn checks off with glazecode.update.checkAutomatically.
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const log = require('./log');
const selfinstall = require('./selfinstall');

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const changed = new vscode.EventEmitter();
let info = null; // { version, repo, appDir }
let available = null; // { version, notesUrl, setup: {name, url, size}, sums: {url} }
let item;
let busy = false;

function readAppInfo() {
  try {
    const product = JSON.parse(fs.readFileSync(path.join(vscode.env.appRoot, 'product.json'), 'utf8'));
    if (!product.glazecodeVersion || !product.glazecodeRepo || /YOUR-GITHUB-USER/.test(product.glazecodeRepo)) return null;
    return { version: product.glazecodeVersion, repo: product.glazecodeRepo, appDir: path.dirname(process.execPath) };
  } catch { return null; }
}

/** How this copy can update itself: { kind: 'win' | 'mac' | 'tar' | 'deb' }, or null for one that can't (portable on Windows, Flatpak, AUR, a dev run). */
function selfInstall() {
  if (!info) return null;
  if (process.platform !== 'win32') return selfinstall.detect(vscode.env.appRoot);
  return !process.env.VSCODE_PORTABLE && fs.existsSync(path.join(info.appDir, 'unins000.exe')) ? { kind: 'win' } : null;
}

function newer(a, b) {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

/**
 * A release is announced only once its files are attached: the build adds them a while after the
 * release is published. Before that, Update would have nothing to install.
 */
function ready(assets, selfInstall, platform = process.platform, arch = process.arch) {
  const names = (assets || []).map((a) => a.name);
  if (selfInstall && platform !== 'win32') return !!selfinstall.pickAsset(assets, selfInstall.kind, arch) && names.includes('SHA256SUMS.txt');
  if (platform === 'darwin') return names.some((n) => n.endsWith('.dmg') && n.includes(`-darwin-${arch === 'arm64' ? 'arm64' : 'x64'}-`));
  if (platform === 'linux') return names.some((n) => /-linux-x64-.*\.(tar\.gz|deb)$/i.test(n));
  const setup = names.some((n) => /Setup-x64-.*\.exe$/i.test(n));
  return selfInstall ? setup && names.includes('SHA256SUMS.txt') : setup || names.some((n) => /win32-.*\.zip$/i.test(n));
}

async function getJson(url, purpose) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'Glazecode-Updater' };
  const entry = log.start({ purpose, method: 'GET', url, headers });
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    const j = await res.json();
    log.finish(entry, { status: res.status, response: `latest release: ${j.tag_name || '?'}` });
    return j;
  } catch (e) {
    log.finish(entry, { error: e.message });
    throw e;
  }
}

async function check(manual = false) {
  if (!info) {
    if (manual) vscode.window.showInformationMessage('Updates are only available in released Glazecode builds.');
    return;
  }
  try {
    const rel = await getJson(`https://api.github.com/repos/${info.repo}/releases/latest`, 'update check');
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    const assets = rel.assets || [];
    const how = selfInstall();
    const setup = how && how.kind !== 'win' ? selfinstall.pickAsset(assets, how.kind) : assets.find((a) => /Setup-x64-.*\.exe$/i.test(a.name));
    const sums = assets.find((a) => a.name === 'SHA256SUMS.txt');
    if (latest && newer(latest, info.version) && !ready(assets, how)) {
      available = null;
      changed.fire();
      render();
      if (manual) vscode.window.showInformationMessage(`Glazecode ${latest} is still being built on GitHub. Try again in a few minutes.`);
    } else if (latest && newer(latest, info.version)) {
      const isNew = !available || available.version !== latest;
      available = {
        version: latest,
        notesUrl: rel.html_url,
        setup: setup && { name: setup.name, url: setup.browser_download_url, size: setup.size },
        sums: sums && { url: sums.browser_download_url },
      };
      changed.fire();
      render();
      if (isNew || manual) offer();
    } else {
      available = null;
      changed.fire();
      render();
      if (manual) vscode.window.showInformationMessage(`Glazecode ${info.version} is the latest version.`);
    }
  } catch (e) {
    if (manual) vscode.window.showWarningMessage(`Couldn't check for updates: ${e.message}`);
  }
}

async function offer() {
  const pick = await vscode.window.showInformationMessage(
    `Glazecode ${available.version} is available (you have ${info.version}).`,
    'Update and restart', "What's new", 'Later',
  );
  if (pick === 'Update and restart') install();
  else if (pick === "What's new") openReleaseNotes();
}

function render() {
  if (!item) return;
  if (available) {
    item.text = busy ? `$(sync~spin) Updating to ${available.version}…` : `$(arrow-circle-up) Update to ${available.version}`;
    item.tooltip = `Glazecode ${available.version} is available. Click to download, verify and install it.`;
    item.show();
  } else {
    item.hide();
  }
}

function openReleaseNotes() {
  const url = (available && available.notesUrl) || (info && `https://github.com/${info.repo}/releases`);
  if (url) vscode.env.openExternal(vscode.Uri.parse(url));
}

async function download(url, dest, purpose, progress, total, token) {
  const headers = { 'User-Agent': 'Glazecode-Updater' };
  const entry = log.start({ purpose, method: 'GET', url, headers });
  const ctl = new AbortController();
  const sub = token && token.onCancellationRequested(() => ctl.abort());
  try {
    const res = await fetch(url, { headers, signal: ctl.signal, redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${path.basename(url)}`);
    const size = total || Number(res.headers.get('content-length')) || 0;
    const out = fs.createWriteStream(dest);
    const reader = res.body.getReader();
    let got = 0;
    let lastPct = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(value)) await new Promise((r) => out.once('drain', r));
      if (progress && size) {
        const pct = Math.floor((got / size) * 100);
        if (pct > lastPct) { progress.report({ increment: pct - lastPct, message: `${(got / 1048576).toFixed(0)} of ${(size / 1048576).toFixed(0)} MB` }); lastPct = pct; }
      }
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
    log.finish(entry, { status: res.status, response: `${got} bytes → ${dest}` });
  } catch (e) {
    log.finish(entry, { error: e.name === 'AbortError' ? 'cancelled' : e.message });
    throw e;
  } finally {
    if (sub) sub.dispose();
  }
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function signature(file) {
  return new Promise((resolve) => {
    const ps = `$s = Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; @{ status = [string]$s.Status; subject = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { '' } } | ConvertTo-Json -Compress`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 30000 }, (err, stdout) => {
      try { resolve(JSON.parse(stdout)); } catch { resolve({ status: 'Unknown', subject: '' }); }
    });
  });
}

async function install() {
  if (busy) return;
  // check again first: the files may have been added since the last check
  await check(false);
  if (!available) { await check(true); return; }
  const how = selfInstall();
  if (!how || !available.setup) { openReleaseNotes(); return; }
  if (!available.sums) {
    vscode.window.showErrorMessage('This release has no SHA256SUMS.txt, so it cannot be verified. Download it manually from GitHub.');
    return;
  }
  busy = true;
  render(); changed.fire();
  // The file we run gets a name made here from the version, never the name GitHub sends (that one is only
  // used to find its line in SHA256SUMS.txt)
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(available.version)) {
    busy = false;
    render(); changed.fire();
    vscode.window.showErrorMessage(`Update failed: unexpected version "${available.version}". Nothing was installed.`);
    return;
  }
  let dir = '';
  let next = null; // the new version, unpacked and waiting (macOS and Linux)
  let handed = false; // the swap has started and cleans up after itself
  try {
    if (how.kind === 'win') fs.mkdirSync(dir = path.join(os.tmpdir(), 'glazecode-update'), { recursive: true });
    else dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glazecode-update-')); // /tmp is shared with other users: a new folder only this one can open
    const setupPath = path.join(dir, how.kind === 'win' ? `Glazecode-Setup-${available.version}.exe` : selfinstall.fileName(how.kind, available.version));
    const sumsPath = path.join(dir, 'SHA256SUMS.txt');
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Downloading Glazecode ${available.version}`, cancellable: true },
      async (progress, token) => {
        await download(available.sums.url, sumsPath, 'update checksums', null, 0, token);
        await download(available.setup.url, setupPath, 'update download', progress, available.setup.size, token);
      },
    );

    const expected = fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/)
      .map((l) => l.trim().split(/\s+\*?/))
      .find(([, name]) => name === available.setup.name);
    const actual = await sha256(setupPath);
    if (!expected || expected[0].toLowerCase() !== actual) {
      fs.rmSync(setupPath, { force: true });
      throw new Error(`Checksum mismatch for ${available.setup.name}. The download was deleted and nothing was installed.`);
    }

    const current = how.kind === 'win' ? await signature(process.execPath) : {};
    if (current.status === 'Valid') {
      const installer = await signature(setupPath);
      if (installer.status !== 'Valid' || installer.subject !== current.subject) {
        fs.rmSync(setupPath, { force: true });
        throw new Error('The new installer is not signed by the same publisher as this copy of Glazecode. Nothing was installed.');
      }
    }

    const working = (title, f) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, f);
    if (how.kind === 'mac' || how.kind === 'tar') next = await working(`Preparing Glazecode ${available.version}…`, () => selfinstall.stage(how, setupPath, available.version));

    const ok = await vscode.window.showInformationMessage(
      `Glazecode ${available.version} is downloaded and verified (SHA-256 ${actual.slice(0, 12)}…). ${how.kind === 'deb' ? 'Your system asks for your password to install it, then Glazecode closes and reopens.' : 'Glazecode will close, update and reopen.'} Unsaved work is restored.`,
      { modal: true },
      'Restart and update',
    );
    if (ok !== 'Restart and update') return;
    if (how.kind === 'deb' && !await working(`Installing Glazecode ${available.version}…`, () => selfinstall.installDeb(setupPath))) return;
    if (how.kind !== 'win') {
      selfinstall.swapWhenClosed(next || { target: how.target }, { dir });
      handed = true;
    } else spawn(setupPath, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS', '/UPDATE'], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => vscode.commands.executeCommand('workbench.action.quit'), 800);
  } catch (e) {
    if (e.name !== 'AbortError') vscode.window.showErrorMessage(`Update failed: ${e.message}`);
  } finally {
    if (!handed && how.kind !== 'win') for (const d of [dir, next && next.room]) if (d) fs.rm(d, { recursive: true, force: true }, () => {});
    busy = false;
    render(); changed.fire();
  }
}

function init(context) {
  info = readAppInfo();
  // far left of the status bar, so it's the first thing there and not lost among the right-hand items
  item = vscode.window.createStatusBarItem('glazecode.update', vscode.StatusBarAlignment.Left, 100000);
  item.name = 'Glazecode Update';
  item.command = 'glazecode.installUpdate';
  item.backgroundColor = new vscode.ThemeColor('statusBarItem.prominentBackground');
  item.color = new vscode.ThemeColor('statusBarItem.prominentForeground');
  context.subscriptions.push(item, changed);

  const auto = () => vscode.workspace.getConfiguration('glazecode').get('update.checkAutomatically', true);
  if (info) {
    // a few seconds after every launch: late enough not to slow the start, early enough to be seen
    const first = setTimeout(() => auto() && check(false), 4000);
    const every = setInterval(() => auto() && check(false), CHECK_EVERY_MS);
    context.subscriptions.push({ dispose: () => { clearTimeout(first); clearInterval(every); } });
    // switched off: hide any update already found (banner, badge, status bar); switched on: look right away
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('glazecode.update.checkAutomatically')) return;
      if (auto()) check(false);
      else if (available && !busy) { available = null; render(); changed.fire(); }
    }));
  }
}

module.exports = {
  init, check, install, openReleaseNotes, newer, ready,
  available: () => available,
  busy: () => busy,
  currentVersion: () => info && info.version,
  onDidChange: changed.event,
};
