// Updates the AUR and Flathub files in packaging/ to a published release: its version, download address and checksums.
//   node build/packages.js 0.5.1
// The checksums come from the release itself (GitHub lists each file's SHA-256), so nothing is downloaded.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v || '')) { console.error('usage: node build/packages.js <version>'); process.exit(1); }
const root = path.join(__dirname, '..');
const repo = require(path.join(root, 'brand.json')).githubRepo;
const assets = JSON.parse(execFileSync('gh', ['release', 'view', `v${v}`, '--repo', repo, '--json', 'assets,publishedAt'], { encoding: 'utf8' }));
const tar = assets.assets.find((a) => a.name === `Glazecode-linux-x64-${v}.tar.gz`);
if (!tar || !/^sha256:/.test(tar.digest || '')) { console.error(`v${v} has no Linux tar.gz with a checksum yet`); process.exit(1); }
const sha = tar.digest.slice(7);
const git = (...a) => execFileSync('git', a, { cwd: root });
const at = (file) => crypto.createHash('sha256').update(git('show', `v${v}:${file}`)).digest('hex');

const aur = path.join(root, 'packaging', 'aur');
const desktop = crypto.createHash('sha256').update(fs.readFileSync(path.join(aur, 'glazecode.desktop'))).digest('hex');
const sums = [sha, at('build/assets/icon_512.png'), at('LICENSE'), desktop];
let pkg = fs.readFileSync(path.join(aur, 'PKGBUILD'), 'utf8')
  .replace(/^pkgver=.*$/m, `pkgver=${v}`).replace(/^pkgrel=.*$/m, 'pkgrel=1')
  .replace(/sha256sums=\([\s\S]*?\)/, `sha256sums=(${sums.map((s) => `'${s}'`).join('\n            ')})`);
fs.writeFileSync(path.join(aur, 'PKGBUILD'), pkg);
let info = fs.readFileSync(path.join(aur, '.SRCINFO'), 'utf8')
  .replace(/pkgver = .*/, `pkgver = ${v}`).replace(/pkgrel = .*/, 'pkgrel = 1')
  .replace(/\d+\.\d+\.\d+(?=\.tar\.gz|\/)/g, v).replace(/\/v\d+\.\d+\.\d+\//g, `/v${v}/`);
let n = 0;
info = info.replace(/sha256sums = .*/g, () => `sha256sums = ${sums[n++]}`);
fs.writeFileSync(path.join(aur, '.SRCINFO'), info);

const fh = path.join(root, 'packaging', 'flathub');
const id = 'io.github.alexoftheforest.Glazecode';
let man = fs.readFileSync(path.join(fh, `${id}.yml`), 'utf8')
  .replace(/download\/v[\d.]+\/Glazecode-linux-x64-[\d.]+\.tar\.gz\n(\s+)sha256: \w+/, `download/v${v}/Glazecode-linux-x64-${v}.tar.gz\n$1sha256: ${sha}`)
  .replace(/glazecode\/v[\d.]+\/build\/assets\/icon_512\.png\n(\s+)sha256: \w+/, `glazecode/v${v}/build/assets/icon_512.png\n$1sha256: ${sums[1]}`);
fs.writeFileSync(path.join(fh, `${id}.yml`), man);
const meta = path.join(fh, `${id}.metainfo.xml`);
let xml = fs.readFileSync(meta, 'utf8');
if (!xml.includes(`<release version="${v}"`)) {
  const notes = process.argv[3] || `Glazecode ${v}: see https://github.com/${repo}/releases/tag/v${v}`;
  xml = xml.replace('  <releases>\n', `  <releases>\n    <release version="${v}" date="${assets.publishedAt.slice(0, 10)}">\n      <description>\n        <p>${notes.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>\n      </description>\n    </release>\n`);
  fs.writeFileSync(meta, xml);
}
console.log(`packaging/ updated to ${v} (tar.gz ${sha.slice(0, 12)}…)`);
