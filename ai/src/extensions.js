// Make your own Glazecode extension: a starter project, a .vsix package you can install or share,
// and a shortcut to extensions other people published.
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

// ---------- .vsix (a zip with a manifest), written without any packages ----------

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };

function zip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = zlib.deflateRawSync(data);
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(useDeflate ? 8 : 0, 8);
    head.writeUInt32LE(0, 10); head.writeUInt32LE(crc, 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28);
    parts.push(head, nameBuf, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(useDeflate ? 8 : 0, 10);
    cen.writeUInt32LE(0, 12); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += head.length + nameBuf.length + body.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cenBuf, end]);
}

const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

/** Problems that would stop the editor from installing it, in plain words. */
function checkManifest(pkg) {
  const errs = [];
  if (!/^[a-z0-9][a-z0-9-]*$/.test(pkg.name || '')) errs.push('"name" must be lowercase letters, digits and dashes');
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(pkg.publisher || '')) errs.push('"publisher" is missing (your name on Open VSX, letters, digits and dashes)');
  if (!/^\d+\.\d+\.\d+/.test(pkg.version || '')) errs.push('"version" must look like 1.0.0');
  if (!pkg.engines || !pkg.engines.vscode) errs.push('"engines": { "vscode": "^1.90.0" } is missing');
  if (pkg.main && !fs.existsSync(path.join(pkg.__dir, pkg.main)) && !fs.existsSync(path.join(pkg.__dir, `${pkg.main}.js`))) errs.push(`"main" points to ${pkg.main}, which doesn't exist`);
  return errs;
}

function packVsix(dir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  pkg.__dir = dir;
  const errs = checkManifest(pkg);
  if (errs.length) throw new Error(errs.join('; '));
  const files = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['.git', '.vscode', '.glazecode'].includes(e.name) || e.name.endsWith('.vsix')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile()) files.push({ name: `extension/${r}`, data: fs.readFileSync(path.join(d, e.name)) });
    }
  };
  walk(dir, '');
  const deps = (pkg.extensionDependencies || []).join(',');
  const tags = [...new Set(['glazecode', ...(pkg.keywords || [])])].join(',');
  const manifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(pkg.name)}" Version="${xml(pkg.version)}" Publisher="${xml(pkg.publisher)}" />
    <DisplayName>${xml(pkg.displayName || pkg.name)}</DisplayName>
    <Description xml:space="preserve">${xml(pkg.description || '')}</Description>
    <Tags>${xml(tags)}</Tags>
    <Categories>${xml((pkg.categories || ['Other']).join(','))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(pkg.engines.vscode)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="${xml(deps)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
    </Properties>
    ${files.some((f) => f.name === 'extension/LICENSE' || f.name === 'extension/LICENSE.md') ? `<License>extension/${files.some((f) => f.name === 'extension/LICENSE') ? 'LICENSE' : 'LICENSE.md'}</License>` : ''}
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code" /></Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    ${files.some((f) => f.name === 'extension/README.md') ? '<Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />' : ''}
  </Assets>
</PackageManifest>
`;
  const exts = [...new Set(files.map((f) => path.extname(f.name).toLowerCase()).filter(Boolean)), '.vsixmanifest'];
  const types = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${exts.map((e) => `<Default Extension="${xml(e)}" ContentType="${e === '.json' ? 'application/json' : e === '.js' ? 'application/javascript' : e === '.md' ? 'text/markdown' : e === '.vsixmanifest' ? 'text/xml' : 'application/octet-stream'}" />`).join('')}</Types>
`;
  const out = path.join(dir, `${pkg.name}-${pkg.version}.vsix`);
  fs.writeFileSync(out, zip([{ name: '[Content_Types].xml', data: Buffer.from(types) }, { name: 'extension.vsixmanifest', data: Buffer.from(manifest) }, ...files]));
  return { file: out, pkg };
}

// ---------- starter project ----------

const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

function starter(name, publisher) {
  const id = slug(name) || 'my-extension';
  const cmd = id.split('-')[0].slice(0, 20) || 'hello';
  return {
    'package.json': JSON.stringify({
      name: id,
      displayName: name,
      description: 'A Glazecode extension.',
      version: '0.1.0',
      publisher,
      license: 'MIT',
      engines: { vscode: '^1.90.0' },
      keywords: ['glazecode'],
      categories: ['Other'],
      activationEvents: ['onStartupFinished'],
      extensionDependencies: ['glazecode.glazecode-ai'],
      main: './extension.js',
    }, null, 2) + '\n',
    'extension.js': `// ${name}: a Glazecode extension.
// Glazecode extensions are normal editor extensions, plus Glazecode's own API for the chat.
// After a change: Settings → Extensions → "Install my extension", then reload the window.
const vscode = require('vscode');

async function activate(context) {
  const glaze = await vscode.extensions.getExtension('glazecode.glazecode-ai').activate();

  // An agent: shows up in the chat's mode menu, next to Agent, Ask and Team.
  context.subscriptions.push(glaze.registerAgent({
    name: '${name.replace(/'/g, "\\'")}',
    mode: 'agent', // 'agent' builds and edits files, 'ask' only answers
    instructions: 'Keep every page fast and simple. Use plain HTML and CSS unless I ask for something else.',
    from: '${name.replace(/'/g, "\\'")}',
  }));

  // A command: type /${cmd} in the chat. Text you return is sent to the chat as a message.
  context.subscriptions.push(glaze.registerCommand({
    name: '${cmd}',
    description: 'Ask for a short summary of the project',
    run: (args, info) => {
      if (!info.projectFolder) return 'Which project should I look at? None is open yet.';
      return \`Give me a short summary of this project\${args ? \` with a focus on \${args}\` : ''}: what it does and which files matter most.\`;
    },
  }));

  // Everything the editor offers works too, for example a command in the Command Palette:
  context.subscriptions.push(vscode.commands.registerCommand('${id}.hello', () => {
    vscode.window.showInformationMessage('Hello from ${name.replace(/'/g, "\\'")}!');
  }));
}

function deactivate() {}

module.exports = { activate, deactivate };
`,
    'README.md': `# ${name}

A Glazecode extension.

## Try it

In Glazecode: **Settings → Extensions → Install my extension**, pick this folder, then reload the window.
Type \`/${cmd}\` in the chat, or pick **${name}** from the mode menu under the chat box.

## What you can use

\`\`\`js
const glaze = await vscode.extensions.getExtension('glazecode.glazecode-ai').activate();
glaze.registerAgent({ name, instructions, mode: 'agent' | 'ask', model?, server? }); // → Disposable
glaze.registerCommand({ name, description, argument?, run(args, { projectFolder, model }) }); // → Disposable
glaze.prefill(text);       // put text in the chat box
glaze.send(text);          // send text to the chat
glaze.projectFolder();     // the chat's project folder, or null
\`\`\`

Plus the whole editor extension API: https://code.visualstudio.com/api

## Share it

- **As a file:** "Install my extension" also writes \`${id}-0.1.0.vsix\` next to this README. Others install it with
  *Extensions → ⋯ → Install from VSIX…*.
- **On the extension store:** Glazecode uses [Open VSX](https://open-vsx.org). Create an account and a token there, then run
  \`npx ovsx publish ${id}-0.1.0.vsix -p <token>\`. Keep the \`glazecode\` keyword: Glazecode users find extensions by it
  (*Settings → Extensions → Find extensions*).
`,
    LICENSE: `MIT License\n\nCopyright (c) ${new Date().getFullYear()} ${publisher}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.\n`,
  };
}

async function newExtension() {
  const name = await vscode.window.showInputBox({ title: 'New Glazecode extension', prompt: 'What should it be called?', placeHolder: 'e.g. Website Helper', ignoreFocusOut: true, validateInput: (v) => (slug(v) ? undefined : 'Use at least one letter or digit') });
  if (!name) return;
  const publisher = await vscode.window.showInputBox({ title: 'Your publisher name', prompt: 'Your name on the extension store (letters, digits, dashes). You can change it later in package.json.', value: slug(os.userInfo().username) || 'me', ignoreFocusOut: true, validateInput: (v) => (/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(v) ? undefined : 'Letters, digits and dashes only') });
  if (!publisher) return;
  const base = path.join(os.homedir(), 'Glazecode Extensions');
  let dir = path.join(base, slug(name));
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(base, `${slug(name)}-${i}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(starter(name.trim(), publisher))) fs.writeFileSync(path.join(dir, file), text);
  await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), { forceNewWindow: true });
}

async function installOwn() {
  const ws = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath).find((d) => fs.existsSync(path.join(d, 'package.json')));
  let dir = ws;
  if (!dir) {
    const pick = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: 'Pick your extension folder', defaultUri: vscode.Uri.file(path.join(os.homedir(), 'Glazecode Extensions')) });
    if (!pick || !pick.length) return;
    dir = pick[0].fsPath;
  }
  if (!fs.existsSync(path.join(dir, 'package.json'))) return vscode.window.showWarningMessage('That folder has no package.json, so it is not an extension. Use "New extension" to start one.');
  let out;
  try { out = packVsix(dir); } catch (e) { return vscode.window.showErrorMessage(`Can't package it yet: ${e.message}`); }
  try {
    await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(out.file));
  } catch (e) {
    return vscode.window.showErrorMessage(`The editor refused to install it: ${String(e.message || e).split('\n')[0]}`);
  }
  const go = await vscode.window.showInformationMessage(`${out.pkg.displayName || out.pkg.name} is installed. Reload the window to use it. To share it, send ${path.basename(out.file)} (it's in the extension folder).`, 'Reload now', 'Show the file');
  if (go === 'Reload now') vscode.commands.executeCommand('workbench.action.reloadWindow');
  if (go === 'Show the file') vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(out.file));
}

function findOthers() {
  return vscode.commands.executeCommand('workbench.extensions.search', 'glazecode');
}

module.exports = { zip, crc32, packVsix, starter, checkManifest, slug, newExtension, installOwn, findOthers };
