// Updates a real, built Glazecode the way the Update button does, on macOS or Linux. Run by release.yml after each build:
//   node build/check-update.js dist/Glazecode-linux-x64-<ver>.tar.gz
//   node build/check-update.js dist/Glazecode-darwin-<arch>-<ver>.dmg      (also starts the new version)
//   sudo node build/check-update.js dist/glazecode_<ver>_amd64.deb         (installs it on this system)
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const S = require('../ai/src/selfinstall');

const file = path.resolve(process.argv[2] || '');
const version = (path.basename(file).match(/(\d+\.\d+\.\d+)/) || [])[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`  ${ok ? '✓' : '✗'} ${what}`); if (!ok) process.exitCode = 1; return ok; };
const until = async (f, seconds) => { for (let i = 0; i < seconds * 4; i++) { if (f()) return true; await sleep(250); } return false; };
const product = (appRoot) => path.join(appRoot, 'product.json');
const versionOf = (appRoot) => { try { return JSON.parse(fs.readFileSync(product(appRoot), 'utf8')).glazecodeVersion; } catch { return ''; } };

(async () => {
  console.log(`Update to ${version} from ${path.basename(file)}`);
  if (file.endsWith('.deb')) {
    execFileSync('apt-get', ['install', '-y', file], { stdio: 'ignore' });
    const root = '/usr/share/glazecode/resources/app';
    const p = JSON.parse(fs.readFileSync(product(root), 'utf8'));
    fs.writeFileSync(product(root), JSON.stringify({ ...p, glazecodeVersion: '0.0.1' }));
    const how = S.detect(root);
    if (!check(how && how.kind === 'deb', 'a copy installed from the .deb is recognised')) return;
    // apt leaves a package alone that is there in the same version, so the old one goes first
    execFileSync('dpkg', ['-r', '--force-depends', 'glazecode'], { stdio: 'ignore' });
    check(await S.installDeb(file), 'the package manager installs it');
    check(versionOf(root) === version, 'the new version is in place');
    return;
  }

  const mac = file.endsWith('.dmg');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'glazecode check ')); // with spaces, like real folders have
  const target = path.join(home, mac ? 'Glazecode.app' : 'My Glazecode');
  const root = mac ? path.join(target, 'Contents', 'Resources', 'app') : path.join(target, 'resources', 'app');
  const first = await S.stage({ kind: mac ? 'mac' : 'tar', target }, file, version);
  fs.renameSync(first.staged, target);
  fs.rmSync(first.room, { recursive: true, force: true });
  const old = () => { const p = JSON.parse(fs.readFileSync(product(root), 'utf8')); fs.writeFileSync(product(root), JSON.stringify({ ...p, glazecodeVersion: '0.0.1' })); };
  old();
  if (!mac) { fs.mkdirSync(path.join(target, 'data')); fs.writeFileSync(path.join(target, 'data', 'mine.txt'), 'keep me'); fs.writeFileSync(path.join(target, '.my notes'), 'me too'); }

  const how = S.detect(root);
  if (!check(how && how.target === target && how.kind === (mac ? 'mac' : 'tar'), 'this copy can update itself')) return;

  let wrong = '';
  try { await S.stage(how, file, '9.9.9'); } catch (e) { wrong = e.message; }
  check(/9\.9\.9/.test(wrong) && fs.readdirSync(home).length === 1, 'a download with another version inside is refused and cleaned up');

  // closing was cancelled: nothing changes
  const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'glazecode-update-'));
  let editor = spawn('sleep', ['600'], { stdio: 'ignore' });
  let dir = temp();
  S.swapWhenClosed(await S.stage(how, file, version), { pid: editor.pid, dir, wait: 4 });
  check(await until(() => !fs.existsSync(dir), 30) && versionOf(root) === '0.0.1' && fs.readdirSync(home).length === 1, 'when Glazecode stays open, nothing changes and the download is removed');

  dir = temp();
  S.swapWhenClosed(await S.stage(how, file, version), { pid: editor.pid, dir });
  await sleep(1500);
  check(versionOf(root) === '0.0.1', 'it waits until Glazecode has closed');
  editor.kill();
  check(await until(() => versionOf(root) === version, 60), 'then the new version takes its place');
  check(await until(() => !fs.existsSync(dir) && fs.readdirSync(home).length === 1, 60), 'and everything it needed for that is removed');
  if (mac) {
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', target]);
    const running = (part) => { try { return execFileSync('pgrep', ['-f', path.join(target, 'Contents', part)], { encoding: 'utf8' }).trim(); } catch { return ''; } };
    // a window has a process of its own: the program alone could still be about to crash
    check(await until(() => running('MacOS') && running('Frameworks/Glazecode Helper .Renderer.'), 90), 'the new version starts and opens a window');
    await sleep(5000);
    check(!!running('MacOS'), 'and stays open');
    for (const pid of running('MacOS').split('\n').filter(Boolean)) { try { process.kill(Number(pid)); } catch { /* gone */ } }
    await sleep(2000);
  } else {
    check(fs.readFileSync(path.join(target, 'data', 'mine.txt'), 'utf8') === 'keep me' && fs.readFileSync(path.join(target, '.my notes'), 'utf8') === 'me too', 'your own files in the folder are still there');
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
})().catch((e) => { console.error(e); process.exitCode = 1; });
