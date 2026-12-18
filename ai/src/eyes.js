// Looks at a page the way a visitor does: the browser that is already on this PC opens it without a window and takes a
// picture, once as a computer and once as a phone. Nothing is downloaded. The pictures are shown in the chat, and a
// connected model that can see pictures gets them to check its own work.
'use strict';
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function places() {
  if (process.platform === 'win32') {
    const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    return ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe', 'BraveSoftware/Brave-Browser/Application/brave.exe', 'Chromium/Application/chrome.exe'].flatMap((p) => roots.map((r) => path.join(r, p)));
  }
  if (process.platform === 'darwin') return ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'].map((n) => `/Applications/${n}.app/Contents/MacOS/${n}`);
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'].flatMap((n) => ['/usr/bin', '/usr/local/bin', '/snap/bin'].map((d) => path.join(d, n)));
}
let found;
/** The browser that can take the pictures, or ''. */
function browser() {
  if (found === undefined) found = places().find((p) => fs.existsSync(p)) || '';
  return found;
}

/** Opens a page in a browser of its own (an empty profile: no sign-ins, no history) and waits until it closes. */
function open(args, ms) {
  return new Promise((resolve) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glazecode-eyes-'));
    const child = cp.spawn(browser(), ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--mute-audio', '--hide-scrollbars', `--user-data-dir=${dir}`, ...args(dir)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const parts = [];
    child.stdout.on('data', (d) => parts.push(d));
    const timer = setTimeout(() => {
      if (process.platform === 'win32') cp.spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }).on('error', () => {});
      else child.kill('SIGKILL');
    }, ms);
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      let shot = null;
      try { shot = fs.readFileSync(path.join(dir, 'shot.png')); } catch { /* no picture */ }
      resolve({ out: Buffer.concat(parts).toString('utf8'), shot });
      // the browser lets go of its folder a moment after it ended
      setTimeout(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }, () => {}), 300);
    };
    child.on('error', end);
    child.on('close', end);
  });
}

const onlyHere = (url) => { try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname); } catch { return false; } };

/** A picture of a page on this PC as PNG, or null. */
async function shoot(url, { width = 1280, height = 900, ms = 15000 } = {}) {
  if (!browser() || !onlyHere(url)) return null;
  return (await open((dir) => [`--screenshot=${path.join(dir, 'shot.png')}`, `--window-size=${width},${height}`, '--virtual-time-budget=5000', url], ms)).shot;
}

/** The page as the browser built it (after its scripts ran), as HTML. '' when there is no browser. */
async function dom(url, { ms = 15000 } = {}) {
  if (!browser() || !onlyHere(url)) return '';
  return (await open(() => ['--dump-dom', '--virtual-time-budget=5000', url], ms)).out;
}

/** Both pictures: [{ label, url }], url being a data: address. */
async function look(url) {
  const out = [];
  for (const [label, width] of [['computer', 1280], ['phone', 500]]) {
    const png = await shoot(url, { width });
    if (png) out.push({ label, url: `data:image/png;base64,${png.toString('base64')}` });
  }
  return out;
}

module.exports = { browser, shoot, dom, look };
