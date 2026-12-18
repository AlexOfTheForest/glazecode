// Mistakes in React projects that have exactly one right fix, fixed here instead of by the model.
// Small models often miss them even when told: a component exported with braces but imported
// without, a hook used without importing it, an icon that was never imported.
'use strict';
const fs = require('fs');
const path = require('path');
const { ICONS } = require('./website');
const { unfence } = require('./files');

const HOOKS = ['useState', 'useEffect', 'useRef', 'useMemo', 'useCallback', 'useContext', 'useReducer', 'useId', 'useLayoutEffect'];
const SOURCE = /\.(jsx|tsx|js|ts)$/;

function sources(root) {
  const out = [];
  const walk = (dir, depth) => {
    let list = [];
    try { list = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory() && depth < 5) walk(rel, depth + 1);
      else if (SOURCE.test(e.name)) out.push(rel);
    }
  };
  walk('src', 0);
  return out;
}

/** Names this file declares or imports. */
function declared(code) {
  const names = new Set();
  for (const m of code.matchAll(/import\s+(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from/g)) {
    if (m[1]) names.add(m[1]);
    for (const n of (m[2] || '').split(',')) { const k = n.trim().split(/\s+as\s+/).pop(); if (k) names.add(k); }
  }
  for (const m of code.matchAll(/\b(?:function|const|let|var|class)\s+(\w+)/g)) names.add(m[1]);
  return names;
}

/** Add names to the "import { … } from 'pkg'" line, or a new import line after the others. */
function addImport(code, names, pkg) {
  const re = new RegExp(`import\\s*(\\w+\\s*,\\s*)?\\{([^}]*)\\}\\s*from\\s*['"]${pkg}['"];?`);
  if (re.test(code)) return code.replace(re, (all, def, list) => `import ${def || ''}{ ${[...list.split(',').map((n) => n.trim()).filter(Boolean), ...names].join(', ')} } from '${pkg}';`);
  const plain = new RegExp(`import\\s+(\\w+)\\s+from\\s*['"]${pkg}['"];?`);
  if (plain.test(code)) return code.replace(plain, (all, def) => `import ${def}, { ${names.join(', ')} } from '${pkg}';`);
  const imports = [...code.matchAll(/^import .*$/gm)];
  const at = imports.length ? imports[imports.length - 1].index + imports[imports.length - 1][0].length + 1 : 0;
  return `${code.slice(0, at)}import { ${names.join(', ')} } from '${pkg}';\n${code.slice(at)}`;
}

function resolve(root, fromRel, spec) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  for (const ext of ['', '.jsx', '.tsx', '.js', '.ts', '/index.jsx', '/index.js', '/index.tsx']) {
    const rel = base + ext;
    if (SOURCE.test(rel) && fs.existsSync(path.join(root, rel))) return rel;
  }
  return null;
}

/** Fix what can be fixed for sure. Returns what changed: [{ rel, what }]. Running it twice changes nothing more. */
function fixProject(root) {
  if (!root || !fs.existsSync(path.join(root, 'src'))) return [];
  const list = sources(root);
  const code = new Map(list.map((rel) => [rel, fs.readFileSync(path.join(root, rel), 'utf8')]));
  const changes = [];
  let pkg = '';
  try { pkg = fs.readFileSync(path.join(root, 'package.json'), 'utf8'); } catch { /* none */ }
  const hasLucide = /"lucide-react"/.test(pkg) || [...code.values()].some((c) => /from\s+['"]lucide-react['"]/.test(c));
  const icons = new Set(ICONS);

  // markdown that ended up in a code file: a ``` fence at the top or bottom, or the file's path as its first line
  for (const rel of list) {
    const c = code.get(rel);
    let out = unfence(rel, c);
    const first = out.match(/^[ \t]*(?:\/\/[ \t]*)?[*_`"']*([\w@.\-/]+\.(?:jsx?|tsx?|mjs|cjs))[*_`"']*:?[ \t]*\r?\n/);
    if (first && (first[1] === rel || rel.endsWith('/' + first[1]))) out = out.slice(first[0].length);
    if (out !== c) { code.set(rel, out); changes.push({ rel, kind: 'markdown-in-code', what: 'removed markdown that was left in the code' }); }
  }

  for (const rel of list) {
    let c = code.get(rel);
    if (!/\.(jsx|tsx)$/.test(rel) && !/<[A-Z]/.test(c)) continue;
    const have = declared(c);
    const hooks = HOOKS.filter((h) => new RegExp(`\\b${h}\\s*\\(`).test(c) && !have.has(h));
    if (hooks.length) { c = addImport(c, hooks, 'react'); changes.push({ rel, kind: 'hook-import', what: `imported ${hooks.join(', ')} from react` }); }
    if (hasLucide) {
      const missing = [...new Set([...c.matchAll(/<([A-Z][A-Za-z0-9]*)\b/g)].map((m) => m[1]))].filter((n) => icons.has(n) && !have.has(n));
      if (missing.length) { c = addImport(c, missing, 'lucide-react'); changes.push({ rel, kind: 'icon-import', what: `imported the ${missing.join(', ')} icon${missing.length > 1 ? 's' : ''}` }); }
    }
    code.set(rel, c);
  }

  // imports that don't match how the other file exports
  for (const rel of list) {
    for (const m of code.get(rel).matchAll(/import\s+(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolve(root, rel, m[3]);
      if (!target || !code.has(target)) continue;
      let t = code.get(target);
      const hasDefault = /\bexport\s+default\b/.test(t);
      if (m[1] && !hasDefault && new RegExp(`\\bexport\\s+(?:function|const|let|class)\\s+${m[1]}\\b`).test(t)) {
        t = `${t.replace(/\s*$/, '')}\n\nexport default ${m[1]};\n`;
        changes.push({ rel: target, kind: 'default-export', what: `added "export default ${m[1]}" (${rel} imports it that way)` });
      }
      for (const n of (m[2] || '').split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
        const named = new RegExp(`\\bexport\\s+(?:function|const|let|class)\\s+${n}\\b|\\bexport\\s*\\{[^}]*\\b${n}\\b`).test(t);
        if (!named && new RegExp(`\\bexport\\s+default\\s+(?:function\\s+${n}\\b|${n}\\s*;?\\s*$)`, 'm').test(t)) {
          t = `${t.replace(/\s*$/, '')}\n\nexport { ${n} };\n`;
          changes.push({ rel: target, kind: 'named-export', what: `added "export { ${n} }" (${rel} imports it with braces)` });
        }
      }
      code.set(target, t);
    }
  }

  const touched = new Set(changes.map((x) => x.rel));
  for (const rel of touched) fs.writeFileSync(path.join(root, rel), code.get(rel));
  return changes;
}

/**
 * A CommonJS file that calls a function it never declares or imports, while exactly one other file of the project
 * exports a function of that name: the require line was forgotten (small models often do). It is added, nothing else.
 * Only when every use of the name is a plain call, so a parameter or a variable of that name never gets one.
 */
function requires(root, touched) {
  const all = (() => { try { return require('./files').listProject(root, 2000).filter((f) => /\.c?js$/.test(f) && !/(^|\/)node_modules\//.test(f)); } catch { return []; } })();
  const read = (rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return ''; } };
  const plain = (c) => c.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, (m, q) => (q ? '""' : ''));
  const exporters = new Map();
  for (const rel of all) {
    const c = plain(read(rel));
    const names = new Set();
    for (const m of c.matchAll(/module\.exports\s*=\s*\{([^}]*)\}/g)) for (const n of m[1].split(',')) { const k = n.trim().split(/\s*:/)[0]; if (/^[\w$]+$/.test(k)) names.add(k); }
    for (const m of c.matchAll(/(?:module\.)?exports\.([\w$]+)\s*=/g)) names.add(m[1]);
    for (const n of names) if (new RegExp(`\\bfunction\\s+${n}\\b|\\b(?:const|let|var)\\s+${n}\\s*=\\s*(?:async\\s*)?(?:function|\\(|[\\w$]+\\s*=>)|exports\\.${n}\\s*=\\s*(?:async\\s*)?(?:function|\\()`).test(c)) (exporters.get(n) || exporters.set(n, []).get(n)).push(rel);
  }
  const changes = [];
  // the other way round: "const { x } = require('./y')", and y.js defines x but forgot to export it
  const wanted = new Map();
  for (const rel of all) {
    for (const m of read(rel).matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      let target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[2]));
      if (!/\.c?js$/.test(target)) target = all.find((f) => f === `${target}.js` || f === `${target}.cjs` || f === `${target}/index.js`) || target;
      if (!all.includes(target)) continue;
      for (const n of m[1].split(',').map((x) => x.trim().split(/\s*:/)[0]).filter((x) => /^[\w$]+$/.test(x))) (wanted.get(target) || wanted.set(target, new Set()).get(target)).add(n);
    }
  }
  for (const [rel, names] of wanted) {
    if (!touched.includes(rel)) continue;
    const raw = read(rel);
    const c = plain(raw);
    if (/^\s*import\s|\bexport\s/m.test(raw) || /module\.exports\s*=\s*(?!\{)|exports\.[\w$]+\s*=/.test(c)) continue; // other ways to export: left alone
    const given = new Set();
    const obj = c.match(/module\.exports\s*=\s*\{([^}]*)\}/);
    if (obj) for (const n of obj[1].split(',')) given.add(n.trim().split(/\s*:/)[0]);
    const missing = [...names].filter((n) => !given.has(n) && new RegExp(`^(?:async\\s+)?function\\s*\\*?\\s*${n}\\b|^(?:const|let|var)\\s+${n}\\s*=`, 'm').test(c));
    if (!missing.length) continue;
    const out = obj ? raw.replace(/module\.exports\s*=\s*\{([^}]*)\}/, (all2, list) => `module.exports = { ${[...list.split(',').map((x) => x.trim()).filter(Boolean), ...missing].join(', ')} }`) : `${raw.replace(/\s*$/, '')}\nmodule.exports = { ${missing.join(', ')} };\n`;
    fs.writeFileSync(path.join(root, rel), out);
    changes.push({ rel, kind: 'export', what: `now exports ${missing.join(', ')}` });
  }
  for (const rel of touched.filter((f) => all.includes(f))) {
    const raw = read(rel);
    if (/^\s*import\s|\bexport\s/m.test(raw) || !/\brequire\s*\(/.test(raw) && !/module\.exports/.test(raw)) continue; // CommonJS only
    const c = plain(raw);
    const add = [];
    for (const [n, from] of exporters) {
      if (from.length !== 1 || from[0] === rel) continue;
      const uses = [...c.matchAll(new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))];
      if (!uses.length || !uses.every((u) => /^\s*\(/.test(c.slice(u.index + n.length)) && !/(?:function|async)\s*$/.test(c.slice(0, u.index)))) continue;
      let spec = path.posix.relative(path.posix.dirname(rel), from[0]).replace(/\.c?js$/, '');
      if (!spec.startsWith('.')) spec = `./${spec}`;
      add.push({ n, spec });
    }
    if (!add.length) continue;
    const lines = raw.split('\n');
    let at = -1;
    lines.forEach((l, i) => { if (/\brequire\s*\(/.test(l) && /^(?:const|let|var)\s/.test(l)) at = i; });
    if (at < 0) at = /^(['"])use strict\1;?\s*$/.test(lines[0] || '') ? 0 : -1;
    lines.splice(at + 1, 0, ...add.map((a) => `const { ${a.n} } = require('${a.spec}');`));
    fs.writeFileSync(path.join(root, rel), lines.join('\n'));
    changes.push({ rel, kind: 'require', what: `got the missing ${add.map((a) => `require of ${a.n}`).join(', ')}` });
  }
  return changes;
}

module.exports = { fixProject, requires };
