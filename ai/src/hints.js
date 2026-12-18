// What an error usually means, in words a small model can act on, and the lines it points at.
// The raw messages ("Unexpected token '<'") rarely say what to change, so a small model guesses
// and often edits the wrong file.
'use strict';
const fs = require('fs');
const path = require('path');

const ICONS = /^[A-Z][a-zA-Z0-9]+$/;
const { CODE_EXT } = require('./langs');
const EXT = CODE_EXT.filter((e) => !['txt', 'md', 'csv', 'svg'].includes(e)).sort((a, b) => b.length - a.length).join('|');

/** One sentence that says how to fix an error, or '' when there is nothing better to say. */
function hint(err) {
  const e = String(err || '');
  let m;
  // other languages: a missing package goes in that language's list of packages
  if ((m = e.match(/ModuleNotFoundError: No module named '([\w.]+)'/))) return `The Python package "${m[1].split('.')[0]}" is not installed. If it is a real package from PyPI, add it to requirements.txt (Glazecode installs it); if it is a file of this project, write it next to main.py.`;
  if (/unresolved import|use of undeclared crate|can't find crate/.test(e)) return 'A crate is used that is not in Cargo.toml. Add it under [dependencies] with a real version, or use the standard library instead.';
  if (/no required module provides package|cannot find package/.test(e)) return 'A Go package is imported that the module does not have. Use the standard library, or a real module path (Glazecode runs go mod tidy).';
  if (/error CS0246|are you missing a using directive/.test(e)) return 'A type or namespace is used that is not there. Add the using line, the missing class file, or the NuGet package to the .csproj.';
  if (/cannot find symbol/.test(e)) return 'Something is used that is never declared or imported. Declare it, import it, or fix the spelling.';
  if (/NameError: name '(\w+)' is not defined/.test(e)) return 'A name is used before it is defined, or never defined. Define it, import it, or fix the spelling.';
  if (/IndentationError|TabError/.test(e)) return 'Python indentation is wrong at that line: use 4 spaces per level and do not mix tabs and spaces.';
  if (/EOFError/.test(e)) return 'The program asked for input but none came (it ran without someone typing). Handle a missing answer instead of crashing.';
  if ((m = e.match(/Failed to resolve import ["']([^"']+)["'] from ["']([^"']+)["']/))) {
    return m[1].startsWith('.')
      ? `${m[2]} imports ${m[1]}, but that file does not exist. Write the file, or remove the import and where it is used.`
      : `${m[2]} imports the package "${m[1]}", which is not installed. Use only packages listed in package.json, or add it there.`;
  }
  if ((m = e.match(/does not provide an export named ['"]?(\w+)['"]?/))) {
    return m[1] === 'default'
      ? 'A file is imported as a default import (import X from), but it has no "export default". Add export default to that component, or import it with braces.'
      : `"${m[1]}" is imported with braces, but the file does not export it by that name. Match the import to the export (export default needs an import without braces).`;
  }
  if (/Element type is invalid/.test(e)) return 'A component is imported the wrong way: a default export imported with braces, or the other way round. Check every import line against the export of that file.';
  if (/"undefined" is not valid JSON|<anonymous_script>:1\s+undefined/.test(e)) return 'JSON.parse got undefined: the text to read was never there. In a plain node:http server, read the body first with req.on(\'data\') and req.on(\'end\'), and parse it in the end handler.';
  if ((m = e.match(/Identifier '([\w$]+)' has already been declared/))) return `${m[1]} is declared twice in the same place. Keep only one of them. Inside a switch all cases share one place: there, put the lines of each case in { } braces.`;
  if ((m = e.match(/Cannot access '([\w$]+)' before initialization/))) return `${m[1]} is used before its own line has run. Often a variable hides a function with the same name, as in const ${m[1]} = ${m[1]}(…): give the variable another name, for example const result = ${m[1]}(…).`;
  if ((m = e.match(/\b(\w+) is not defined\b/))) {
    const name = m[1];
    if (/^use[A-Z]/.test(name)) return `${name} is used but not imported. Add it to the import from 'react', for example: import { ${name} } from 'react'.`;
    if (name === 'React') return "React is used but not imported. Add: import React from 'react'.";
    if (ICONS.test(name)) return `<${name}> is used but never imported or defined. If it is an icon, import it from 'lucide-react'; if it is a component, import it from its file or write it.`;
    return `${name} is used but never defined. Define it, or import it from where it lives.`;
  }
  if (/Adjacent JSX elements must be wrapped/.test(e)) return 'A component returns two elements side by side. Wrap them in one parent: <>…</>.';
  if (/Objects are not valid as a React child/.test(e)) return 'An object is put straight into the page. Show one of its fields (for example {item.name}), not the whole object.';
  if ((m = e.match(/Cannot read propert(?:y|ies) of (undefined|null) \(reading ['"](\w+)['"]\)/))) return `Something is ${m[1]} when its .${m[2]} is read. Make sure the value exists first (a default value, or ?.).`;
  if (/is not a function/.test(e)) return 'Something is called like a function but is not one. Check the name and what that import or prop really is.';
  if (/Unexpected token '?<'?/.test(e) && /\.js\b/.test(e) && !/\.jsx\b/.test(e)) return 'A .js file contains JSX. Rename it to .jsx and change the imports that point to it.';
  if (/Unexpected token '?<'?/.test(e)) return 'The browser got JSX it cannot read: the page was not served by Vite. This is not fixed by editing the code; leave the files as they are.';
  if (/Unterminated JSX contents|Expected corresponding JSX closing tag|JSX element .* has no corresponding closing tag/i.test(e)) return 'A tag is opened but not closed (or closed with the wrong name). Check the tags around that line.';
  if (/Unexpected token|Unexpected end of (input|file)|Expected ["'`]|Missing semicolon|Unterminated string/i.test(e)) return 'A syntax mistake near that line: a missing or extra bracket, quote, comma or tag. Fix that spot only.';
  if (/npm install failed/.test(e)) return 'A package in package.json does not exist or has a wrong version. Keep only real packages with normal versions (for example "^18.3.1").';
  return '';
}

/** The project files an error list names, e.g. "src/App.jsx:12:5 …" or "… from \"src/main.jsx\"". */
function filesIn(errs) {
  const out = new Set();
  const re = new RegExp(`(?:^|[\\s"'(])((?:[\\w.@-]+\\/)*[\\w.@-]+\\.(?:${EXT}))\\b`, 'g');
  for (const e of errs || []) for (const m of String(e).matchAll(re)) if (!/node_modules|site-packages|\.venv/.test(m[1])) out.add(m[1].replace(/^\.?\//, ''));
  return [...out];
}

/** The line of the outermost bracket that is never closed, or 0. Strings, comments and templates are skipped. */
function unclosed(text) {
  const open = [];
  let line = 1;
  const t = String(text || '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '\n') { line++; continue; }
    if (c === '/' && t[i + 1] === '/') { while (i + 1 < t.length && t[i + 1] !== '\n') i++; continue; }
    if (c === '/' && t[i + 1] === '*') { const e = t.indexOf('*/', i + 2); if (e < 0) return line; line += t.slice(i, e).split('\n').length - 1; i = e + 1; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const from = line;
      let k = i + 1;
      for (; k < t.length && t[k] !== c; k++) { if (t[k] === '\\') k++; else if (t[k] === '\n') { if (c !== '`') break; line++; } }
      if (k >= t.length) return c === '`' ? from : 0;
      i = t[k] === '\n' ? k - 1 : k;
      continue;
    }
    if ('({['.includes(c)) open.push({ c, line });
    else if (')}]'.includes(c)) { if (!open.length || open[open.length - 1].c !== '({['[')}]'.indexOf(c)]) return 0; open.pop(); }
  }
  return open.length ? open[0].line : 0;
}

/** "src/App.jsx:12:5 …" → the lines around line 12 of that file, numbered. */
function snippet(err, root, around = 3) {
  const m = String(err || '').match(new RegExp(`((?:[\\w.@-]+\\/)*[\\w.@-]+\\.(?:${EXT})):(\\d+)(?::\\d+)?`));
  if (!m || !root) return '';
  const full = path.resolve(root, m[1]);
  if (!full.startsWith(path.resolve(root))) return '';
  let lines;
  try { lines = fs.readFileSync(full, 'utf8').split(/\r?\n/); } catch { return ''; }
  let at = Number(m[2]);
  if (!at || at > lines.length) return '';
  // "unexpected end" names the last line; what helps is where the missing bracket was opened
  const start = /Unexpected end of (?:input|file)|missing \)|expected declaration|reached end of file/i.test(err) && /\.(?:[cm]?[jt]sx?|java|cs|c|cpp|h|go|rs|php|dart|kt|swift)$/i.test(m[1]) ? unclosed(lines.join('\n')) : 0;
  if (start) {
    const last = Math.min(lines.length, start + 25);
    return `${m[1]}: the bracket opened in line ${start} is never closed. Close it where that part ends:\n${lines.slice(start - 1, last).map((l, i) => `${i ? ' ' : '>'} ${String(start + i).padStart(3)} | ${l}`).join('\n')}`;
  }
  const from = Math.max(1, at - around);
  const to = Math.min(lines.length, at + around);
  const out = [];
  for (let i = from; i <= to; i++) out.push(`${i === at ? '>' : ' '} ${String(i).padStart(3)} | ${lines[i - 1]}`);
  return `${m[1]}, around line ${at}:\n${out.join('\n')}`;
}

/** The errors as the repair message lists them: each with its hint and the code it points at. */
function explain(errs, root) {
  return errs.map((e) => {
    const h = hint(e);
    const s = snippet(e, root);
    return `- ${e}${h ? `\n  How to fix: ${h}` : ''}${s ? `\n\`\`\`\n${s}\n\`\`\`` : ''}`;
  }).join('\n');
}

/** A short, fixed id for the kind of error; counted when "Help improve Glazecode" is on. The text never leaves the PC. */
const KINDS = [
  ['missing-file', /Failed to resolve import ["']\./],
  ['missing-package', /Failed to resolve import/],
  ['export-mismatch', /does not provide an export named|Element type is invalid/],
  ['undefined-hook', /\buse[A-Z]\w* is not defined/],
  ['undefined-react', /\bReact is not defined/],
  ['undefined-component', /\b[A-Z][a-zA-Z0-9]+ is not defined/],
  ['undefined-name', /is not defined/],
  ['adjacent-jsx', /Adjacent JSX elements/],
  ['object-child', /Objects are not valid as a React child/],
  ['null-read', /Cannot read propert/],
  ['not-a-function', /is not a function/],
  ['raw-jsx', /Unexpected token '?<'?/],
  ['unclosed-tag', /Unterminated JSX|corresponding JSX closing tag|has no corresponding closing tag/i],
  ['python-module', /ModuleNotFoundError/],
  ['python-indent', /IndentationError|TabError/],
  ['missing-crate', /unresolved import|undeclared crate|can't find crate/],
  ['compile-error', /error(?:\[E\d+\]| CS\d+)?:/],
  ['syntax', /Unexpected token|Unexpected end of|Missing semicolon|Unterminated string|SyntaxError/i],
  ['crash', /The last lines it printed/],
  ['npm-install', /npm install failed/],
  ['blank-page', /blank|nothing (is )?(shown|visible|rendered)|empty page/i],
  ['greeting-headline', /is a greeting or slogan/],
  ['greeting-heading', /is a greeting\. Replace/],
  ['repeated-heading', /is the same as in|repeats the headline/],
  ['form-does-nothing', /the form does nothing/],
  ['placeholder-text', /lorem ipsum/i],
];
function kind(err) {
  const e = String(err || '');
  const k = KINDS.find(([, re]) => re.test(e));
  return k ? k[0] : 'other';
}

module.exports = { unclosed, hint, snippet, explain, kind, filesIn };
