// Rebrands an extracted VSCodium folder into Glazecode: the Windows or Linux folder, or the macOS .app.
// Usage: node build/patch-app.js <appDir> [version]
// Everything it changes is listed here, so the build is easy to audit.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');
const appDir = path.resolve(process.argv[2] || '');
const brand = JSON.parse(fs.readFileSync(path.join(root, 'brand.json'), 'utf8'));
const mac = fs.existsSync(path.join(appDir, 'Contents', 'Resources', 'app'));
const res = mac ? path.join(appDir, 'Contents', 'Resources', 'app') : path.join(appDir, 'resources', 'app');
if (!fs.existsSync(path.join(res, 'product.json'))) throw new Error(`Not a VSCodium folder: ${appDir}`);

const step = (msg) => console.log(`  • ${msg}`);
const repoUrl = `https://github.com/${brand.githubRepo}`;

// 1. product.json: names, data folder, links, no updates from VSCodium, no telemetry
const productPath = path.join(res, 'product.json');
const product = JSON.parse(fs.readFileSync(productPath, 'utf8'));
const oldExe = `${product.nameShort}.exe`;
const oldApp = product.applicationName;
Object.assign(product, {
  nameShort: brand.nameShort,
  nameLong: brand.nameLong,
  applicationName: brand.applicationName,
  dataFolderName: brand.dataFolderName,
  win32DirName: brand.nameLong,
  win32NameVersion: brand.nameLong,
  win32RegValueName: brand.nameShort,
  win32MutexName: brand.applicationName,
  win32AppUserModelId: `${brand.publisher}.${brand.nameShort}`,
  win32ShellNameShort: brand.nameShort,
  win32x64UserAppId: brand.win32AppId,
  urlProtocol: brand.applicationName,
  serverApplicationName: `${brand.applicationName}-server`,
  serverDataFolderName: `${brand.dataFolderName}-server`,
  tunnelApplicationName: `${brand.applicationName}-tunnel`,
  sharedDataFolderName: `${brand.dataFolderName}-shared`,
  win32TunnelMutex: `${brand.applicationName}-tunnel`,
  win32TunnelServiceMutex: `${brand.applicationName}-tunnelservice`,
  linuxDesktopName: `${brand.applicationName}`,
  darwinBundleIdentifier: `com.${brand.publisher}.${brand.applicationName}`,
  linuxIconName: brand.applicationName,
  reportIssueUrl: `${repoUrl}/issues/new`,
  licenseUrl: `${repoUrl}/blob/main/LICENSE`,
  enableTelemetry: false,
  glazecodeVersion: process.argv[3] || brand.version,
  glazecodeRepo: brand.githubRepo,
  glazecodeStats: brand.statsUrl || '',
  // "Support Glazecode" links (brand.json → support). Empty = the button stays hidden.
  glazecodeSupport: {
    kofi: /^[A-Za-z0-9_]{1,40}$/.test((brand.support || {}).kofi || '') ? brand.support.kofi : '',
  },
});
for (const k of ['updateUrl', 'downloadUrl', 'releaseNotesUrl', 'requestFeatureUrl', 'documentationUrl', 'twitterUrl', 'introductoryVideosUrl', 'tipsAndTricksUrl', 'newsletterSignupUrl', 'keyboardShortcutsUrlWin', 'keyboardShortcutsUrlLinux', 'keyboardShortcutsUrlMac']) delete product[k];
step(`product.json → ${brand.nameLong} (data folder ${brand.dataFolderName}, updates & telemetry off)`);

// 2. Workbench CSS polish (and update its integrity checksum so the app doesn't report "corrupt")
const cssRel = 'vs/workbench/workbench.desktop.main.css';
const cssPath = path.join(res, 'out', ...cssRel.split('/'));
if (fs.existsSync(cssPath)) {
  const marker = '/* ==== Glazecode workbench polish';
  let css = fs.readFileSync(cssPath, 'utf8');
  const at = css.indexOf(marker);
  if (at >= 0) css = css.slice(0, at).replace(/\n+$/, ''); // re-runs replace the old section
  css += '\n' + fs.readFileSync(path.join(__dirname, 'workbench.css'), 'utf8');
  fs.writeFileSync(cssPath, css);
  if (product.checksums && product.checksums[cssRel]) {
    product.checksums[cssRel] = crypto.createHash('sha256').update(fs.readFileSync(cssPath)).digest('base64').replace(/=+$/, '');
  }
  step('workbench.css polish appended');
} else {
  step(`WARNING: ${cssRel} not found, UI polish skipped`);
}

// 2b. Small workbench script: the title-bar gear opens Glazecode Settings (right-click keeps the stock menu)
const jsRel = 'vs/workbench/workbench.desktop.main.js';
const jsPath = path.join(res, 'out', ...jsRel.split('/'));
if (fs.existsSync(jsPath)) {
  const marker = '/* ==== Glazecode workbench script';
  let js = fs.readFileSync(jsPath, 'utf8');
  const at = js.indexOf(marker);
  if (at >= 0) js = js.slice(0, at).replace(/\n+$/, ''); // re-runs replace the old section
  js += '\n' + fs.readFileSync(path.join(__dirname, 'workbench.js'), 'utf8');
  // Stock defaults that make the first second of a new install look like the stock editor. The extension
  // sets the same values, but extension defaults only apply from the second start on (they are cached).
  const DEFAULTS = [
    ['workbench.startupEditor', /default:"welcomePage"/, 'default:"none"'], // Glazecode has its own first-start screen
    ['workbench.activityBar.location', /default:"default"/, 'default:"top"'],
    ['window.menuBarVisibility', /default:\w+\?"compact":"classic"/, 'default:"compact"'],
    ['workbench.layoutControl.enabled', /default:!0/, 'default:!1'],
    ['workbench.secondarySideBar.defaultVisibility', /default:"visibleInWorkspace"/, 'default:"hidden"'], // the right side only holds the editor's own Copilot chat
  ];
  for (const [key, from, to] of DEFAULTS) {
    let changed = 0;
    for (let i = js.indexOf(`"${key}":{`); i >= 0; i = js.indexOf(`"${key}":{`, i + 1)) {
      const part = js.slice(i, i + 900);
      const m = part.match(from);
      if (!m) continue;
      js = js.slice(0, i + m.index) + to + js.slice(i + m.index + m[0].length);
      changed++;
    }
    step(changed ? `default changed: ${key}` : `WARNING: default for ${key} not found`);
  }
  fs.writeFileSync(jsPath, js);
  if (product.checksums && product.checksums[jsRel]) {
    product.checksums[jsRel] = crypto.createHash('sha256').update(fs.readFileSync(jsPath)).digest('base64').replace(/=+$/, '');
  }
  step('workbench script appended (gear opens Glazecode Settings)');
} else {
  step(`WARNING: ${jsRel} not found, gear shortcut skipped`);
}
fs.writeFileSync(productPath, JSON.stringify(product, null, '\t'));

// 3. Bundle the Glazecode core extension (AI, theme, home) as a built-in extension
const extDst = path.join(res, 'extensions', 'glazecode-core');
fs.rmSync(extDst, { recursive: true, force: true });
fs.cpSync(path.join(root, 'ai'), extDst, { recursive: true, filter: (src) => !/(^|[\\/])node_modules([\\/]|$)|\.vsix$/.test(src) });
step('built-in extension glazecode-core installed');

// 4. Branding assets: icons, tiles, empty-editor watermark
const assets = path.join(root, 'build', 'assets');
const linuxIcon = path.join(res, 'resources', 'linux', 'code.png');
if (fs.existsSync(linuxIcon)) fs.copyFileSync(path.join(assets, 'icon_512.png'), linuxIcon);
const icns = path.join(assets, 'icon.icns'); // made by build-mac.sh
if (mac && fs.existsSync(icns)) {
  for (const f of fs.readdirSync(path.join(appDir, 'Contents', 'Resources')).filter((x) => x.endsWith('.icns') && !/^(file|document)/i.test(x))) {
    fs.copyFileSync(icns, path.join(appDir, 'Contents', 'Resources', f));
  }
}
const win32Res = path.join(res, 'resources', 'win32');
if (fs.existsSync(win32Res)) {
  fs.copyFileSync(path.join(assets, 'icon.ico'), path.join(win32Res, 'code.ico'));
  for (const s of [70, 150]) {
    const tile = path.join(win32Res, `code_${s}x${s}.png`);
    if (fs.existsSync(tile)) fs.copyFileSync(path.join(assets, `icon_${s}.png`), tile);
  }
}
const mediaDir = path.join(res, 'out', 'media');
if (fs.existsSync(mediaDir)) {
  for (const f of fs.readdirSync(mediaDir).filter((f) => /^letterpress.*\.svg$/.test(f))) {
    fs.copyFileSync(path.join(assets, 'logo.svg'), path.join(mediaDir, f));
  }
}
// title-bar / about-dialog app icon
for (const rel of [['out', 'media', 'code-icon.svg'], ['out', 'vs', 'workbench', 'browser', 'media', 'code-icon.svg']]) {
  const target = path.join(res, ...rel);
  if (fs.existsSync(target)) fs.copyFileSync(path.join(__dirname, '..', 'ai', 'media', 'logo.svg'), target);
}
step('icons and watermark replaced');

// User-facing texts that still say "VSCodium" (message tables, built-in extension descriptions and
// pop-ups). Copyright headers and links are left alone; the README credits VSCodium.
{
  const word = /(?<![\w/.@-])VSCodium(?![\w/-])/g;
  let n = 0;
  const swap = (file, onlyL10n) => {
    const src = fs.readFileSync(file, 'utf8');
    const out = onlyL10n
      ? src.replace(/l10n\.t\((["'`])((?:\\.|(?!\1)[^\\])*)\1/g, (m) => m.replace(word, brand.nameLong))
      : src.replace(word, brand.nameLong);
    if (out !== src) { fs.writeFileSync(file, out); n++; }
  };
  for (const f of ['nls.messages.json', 'nls.messages.js']) { const p = path.join(res, 'out', f); if (fs.existsSync(p)) swap(p, false); }
  const extRoot = path.join(res, 'extensions');
  for (const ext of fs.readdirSync(extRoot)) {
    if (ext === 'glazecode-core') continue;
    const dir = path.join(extRoot, ext);
    for (const f of ['package.nls.json']) { const p = path.join(dir, f); if (fs.existsSync(p)) swap(p, false); }
    const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js')) swap(p, true); } };
    walk(path.join(dir, 'dist'));
    walk(path.join(dir, 'client', 'dist'));
  }
  step(`renamed VSCodium -> ${brand.nameLong} in ${n} user-facing text files`);
}

// 5. Executable, CLI shims and visual-elements manifest
const newExe = `${brand.nameShort}.exe`;
if (oldExe !== newExe && fs.existsSync(path.join(appDir, oldExe))) {
  fs.renameSync(path.join(appDir, oldExe), path.join(appDir, newExe));
}
if (!mac && oldApp !== brand.applicationName && fs.existsSync(path.join(appDir, oldApp)) && !fs.existsSync(path.join(appDir, newExe))) {
  fs.renameSync(path.join(appDir, oldApp), path.join(appDir, brand.applicationName));
}
const oldManifest = fs.readdirSync(appDir).find((f) => f.endsWith('.VisualElementsManifest.xml'));
if (oldManifest) {
  const m = fs.readFileSync(path.join(appDir, oldManifest), 'utf8').split(oldExe).join(newExe);
  fs.rmSync(path.join(appDir, oldManifest));
  fs.writeFileSync(path.join(appDir, `${brand.nameShort}.VisualElementsManifest.xml`), m);
}
const binDir = mac ? path.join(res, 'bin') : path.join(appDir, 'bin');
if (fs.existsSync(binDir)) {
  for (const f of fs.readdirSync(binDir)) {
    const p = path.join(binDir, f);
    const ext = path.extname(f);
    const renamed = f.startsWith(oldApp) ? brand.applicationName + f.slice(oldApp.length) : f;
    if (ext === '' || ext === '.cmd' || ext === '.sh') {
      // text launcher scripts: point them at the renamed exe
      const txt = fs.readFileSync(p, 'utf8').split(oldExe).join(newExe).split(`$VSCODE_PATH/${oldApp}"`).join(`$VSCODE_PATH/${brand.applicationName}"`);
      fs.rmSync(p);
      fs.writeFileSync(path.join(binDir, renamed), txt, { mode: 0o755 });
    } else if (renamed !== f) {
      fs.renameSync(p, path.join(binDir, renamed)); // binaries (e.g. tunnel): rename only
    }
  }
}
step(`program and command line renamed to ${brand.applicationName}`);
console.log('Patched OK');
