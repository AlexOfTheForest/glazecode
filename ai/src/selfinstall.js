// Installs a downloaded and verified update on macOS and Linux (Windows has its own installer).
//
//  - macOS: the app in the .dmg replaces Glazecode.app, where it is now.
//  - Linux, .tar.gz: the new folder replaces the old one. Anything you added to it (such as "data") comes along.
//  - Linux, .deb: the system's package manager installs it and asks for your password itself. Glazecode never sees it.
//
// The new version is unpacked and checked next to the old one first. Only when Glazecode has closed do the two change
// places, and if that fails the old one goes back. Anything else (Flatpak, AUR, a read-only folder) is left to its own updater.
// Needs no editor, so build/check-update.js can test it on a real Mac and a real Linux.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const DEB_DIR = '/usr/share/glazecode';

function writable(p) { try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; } }

/**
 * How this copy of Glazecode can be updated: { kind: 'mac' | 'tar' | 'deb', target } or null when it can't.
 * appRoot is the editor's resources/app folder.
 */
function detect(appRoot, { platform = process.platform, arch = process.arch, env = process.env } = {}) {
  if (platform === 'darwin') {
    const target = path.resolve(appRoot, '..', '..', '..');
    // started from the disk image, or from Downloads (macOS runs those from a read-only copy): nothing to replace there
    if (!target.endsWith('.app') || /\/AppTranslocation\/|^\/Volumes\//.test(target)) return null;
    return writable(target) && writable(path.dirname(target)) ? { kind: 'mac', target } : null;
  }
  if (platform !== 'linux' || arch !== 'x64' || env.FLATPAK_ID || env.SNAP || env.APPIMAGE) return null;
  const target = path.resolve(appRoot, '..', '..');
  if (target === DEB_DIR) {
    return fs.existsSync('/var/lib/dpkg/info/glazecode.list') && fs.existsSync('/usr/bin/pkexec') && fs.existsSync('/usr/bin/apt-get') ? { kind: 'deb', target } : null;
  }
  if (!fs.existsSync(path.join(target, 'glazecode')) || !writable(target) || !writable(path.dirname(target))) return null;
  try {
    // someone made the sandbox helper belong to root: a new copy wouldn't have that, and might not start
    if (fs.statSync(path.join(target, 'chrome-sandbox')).mode & 0o4000) return null;
  } catch { /* no helper there */ }
  return { kind: 'tar', target };
}

/** The file of a release that fits, or undefined. */
function pickAsset(assets, kind, arch = process.arch) {
  const fits = {
    mac: (n) => n.endsWith('.dmg') && n.includes(`-darwin-${arch === 'arm64' ? 'arm64' : 'x64'}-`),
    tar: (n) => /-linux-x64-.*\.tar\.gz$/.test(n),
    deb: (n) => /^glazecode_.*_amd64\.deb$/.test(n),
  }[kind];
  return fits && (assets || []).find((a) => fits(a.name));
}

/** What the download is called on this PC: a name made here, never the one GitHub sends. */
const fileName = (kind, version) => `glazecode-${version}${{ mac: '.dmg', tar: '.tar.gz', deb: '.deb' }[kind]}`;

function run(file, args, timeout = 5 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(`${stdout}${stderr}`);
      const said = String(stderr || '').trim().split('\n').pop();
      reject(Object.assign(new Error(`${path.basename(file)} failed${said ? `: ${said}` : ''}`), { exit: err.code }));
    });
  });
}

/** The developer account an app is signed with, or '' when it isn't (Glazecode signs "ad hoc" until it has one). */
async function team(app) {
  const out = await run('/usr/bin/codesign', ['-dv', '--verbose=2', app]).catch(() => '');
  const m = out.match(/^TeamIdentifier=(\w+)$/m);
  return m && m[1] !== 'not' ? m[1] : '';
}

function checkVersion(appRoot, version) {
  let p = {};
  try { p = JSON.parse(fs.readFileSync(path.join(appRoot, 'product.json'), 'utf8')); } catch { /* not our app */ }
  if (p.applicationName !== 'glazecode' || p.glazecodeVersion !== version) throw new Error(`The download doesn't hold Glazecode ${version}`);
}

/** Unpacks the new version next to the old one and checks it. Nothing that runs now is touched. Returns { target, staged, room }. */
async function stage({ kind, target }, file, version) {
  // in the same folder as the old one, so that changing places is a rename and can't stop halfway
  const room = fs.mkdtempSync(path.join(path.dirname(target), '.glazecode-update-'));
  try {
    if (kind === 'tar') {
      await run('tar', ['-xzf', file, '-C', room]);
      const staged = path.join(room, 'Glazecode');
      checkVersion(path.join(staged, 'resources', 'app'), version);
      if (!fs.existsSync(path.join(staged, 'glazecode'))) throw new Error('The download has no program in it');
      return { target, staged, room };
    }
    const disk = fs.mkdtempSync(path.join(os.tmpdir(), 'glazecode-disk-'));
    const staged = path.join(room, 'Glazecode.app');
    await run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', disk, file]);
    try {
      await run('/usr/bin/ditto', [path.join(disk, 'Glazecode.app'), staged]);
    } finally {
      await run('/usr/bin/hdiutil', ['detach', '-force', disk]).catch(() => {});
      fs.rm(disk, { recursive: true, force: true }, () => {});
    }
    await run('/usr/bin/codesign', ['--verify', '--deep', staged]);
    checkVersion(path.join(staged, 'Contents', 'Resources', 'app'), version);
    const now = await team(target);
    if (now && await team(staged) !== now) throw new Error('The new version is not signed by the same developer as this copy of Glazecode');
    return { target, staged, room };
  } catch (e) {
    fs.rmSync(room, { recursive: true, force: true });
    throw e;
  }
}

/** Installs the .deb. The system shows its own password window (polkit). Returns false when the user closed it. */
async function installDeb(file) {
  try {
    await run('/usr/bin/pkexec', ['/usr/bin/apt-get', 'install', '-y', file], 15 * 60 * 1000);
    return true;
  } catch (e) {
    if (e.exit === 126) return false;
    if (e.exit === 127) throw new Error('The system didn\'t allow the installation (no password window could be shown)');
    throw e;
  }
}

// Runs after Glazecode has closed. $1 process to wait for, $2 the app, $3 the new version ('' when it is installed already),
// $4 the folder it was unpacked in, $5 'mac' or 'linux', $6 how long to wait (half seconds)
const SWAP = `#!/bin/sh
pid=$1; target=$2; staged=$3; room=$4; system=$5; wait=$6
# the download and this script are in a folder of their own
trap 'case "\${0%/*}" in */glazecode-update-*) rm -rf "\${0%/*}";; esac' EXIT
start() {
  if [ "$system" = mac ]; then open "$target"; else "$target/glazecode" >/dev/null 2>&1 & fi
}
n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n + 1))
  # still open, for example because closing was cancelled: change nothing
  if [ "$n" -gt "$wait" ]; then [ -n "$room" ] && rm -rf "$room"; exit 1; fi
  sleep 0.5
done
sleep 1
if [ -n "$staged" ]; then
  old="$room/old"
  if mv "$target" "$old"; then
    if mv "$staged" "$target"; then
      if [ "$system" = linux ]; then
        # what the user keeps in the folder (data, own files) moves to the new one
        for f in "$old"/* "$old"/.[!.]*; do
          [ -e "$f" ] || [ -L "$f" ] || continue
          name=\${f##*/}
          if [ ! -e "$target/$name" ] && [ ! -L "$target/$name" ]; then mv "$f" "$target/$name" || keep=1; fi
        done
      fi
      [ -z "$keep" ] && rm -rf "$room"
    else
      mv "$old" "$target" && rm -rf "$room"
    fi
  else
    rm -rf "$room"
  fi
fi
start
`;

/** The process that has to end before the files can change: the editor's main one, not this window's. */
const mainPid = (env = process.env) => Number(env.VSCODE_PID) || process.ppid;

/** Waits in the background until Glazecode has closed, puts the new version in place and starts it. */
function swapWhenClosed({ target, staged = '', room = '' }, { pid = mainPid(), dir, system = process.platform === 'darwin' ? 'mac' : 'linux', wait = 240 } = {}) {
  const script = path.join(dir, 'swap.sh');
  fs.writeFileSync(script, SWAP, { mode: 0o700 });
  // the editor's own variables would make the new one start as a plain Node process
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VSCODE_|ELECTRON_|CHROME_)/.test(k)));
  const child = spawn('/bin/sh', [script, String(pid), target, staged, room, system, String(wait)], { detached: true, stdio: 'ignore', cwd: os.homedir(), env });
  child.unref();
  return child;
}

module.exports = { detect, pickAsset, fileName, stage, installDeb, swapWhenClosed, SWAP };
