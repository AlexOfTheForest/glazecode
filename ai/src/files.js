// Turns code blocks in a chat answer into files on disk.
// The model is asked to label each file's code block with its path: ```html index.html
// Writing always stays inside one project folder; paths that try to escape it are refused.
const path = require('path');

const PATH_RE = /^(?:[\w@.\-/\\ ]+\.[\w]+|(?:[\w@.\-]+\/)*(?:Makefile|Dockerfile|Gemfile|Procfile|Rakefile))$/;
const langs = require('./langs');
const DEFAULT_NAMES = { html: 'index.html', css: 'style.css', js: 'script.js', javascript: 'script.js' };

/** How to change a few lines of a file without writing it all again (see edits.js). */
const EDIT_RULES = [
  'To change an EXISTING file, write only the lines that change, in an edit block with its path:',
  '```edit src/app.js',
  '<<<<<<< SEARCH',
  'the lines as they are in the file now, copied exactly, with 2 or 3 lines around them so only one place matches',
  '=======',
  'the same lines as they should be',
  '>>>>>>> REPLACE',
  '```',
  'Several changes to one file go in the same block, one SEARCH/REPLACE after the other. Never shorten the SEARCH lines with "..." and leave out line numbers.',
];

const WHOLE_LINES = 150;
/** For small models (see modelinfo.small): a short file again in full, and changes only where the file is too long for that. */
const WHOLE_RULES = [
  `To change an EXISTING file of up to ${WHOLE_LINES} lines: write the whole file again, complete, in a normal code block with its path. Keep everything in it that the request doesn't change, word for word.`,
  `Only for a file longer than ${WHOLE_LINES} lines, write just the lines that change, in an edit block:`,
  ...EDIT_RULES.slice(1),
  'Write only the files that really change.',
];

/** Instructions appended to every chat system prompt (visible in the traffic log). */
const BASE_RULES = [
  'You work like a coding agent inside the editor. Glazecode writes every file you output straight into the user\'s project and shows it live in the editor, so:',
  '1) Start with ONE short sentence saying what you will do (in the user\'s language).',
  '2) A NEW file, or a short one where most lines change: a fenced code block whose info string is the language and the relative path, e.g. ```html index.html  or  ```jsx src/App.jsx. Always the COMPLETE file content, never "..." or placeholders.',
  ...EDIT_RULES,
  '3) After the files, give at most 3 short lines on what you did and what to try next. Do not explain the code line by line and do not repeat file contents.',
  'Never use absolute paths or "..". Only label code blocks with a path for files you want written.',
  'Never write a note such as "(wrote src/App.jsx)" or "rest unchanged" instead of code: a new file is written out in full, a change is an edit block.',
  'When you change existing code, build on it: reuse the fields, checks and helpers it already has instead of adding a second way to do the same thing, keep its names and style, and put each change in the file and class where that behaviour already lives.',
  'To move, rename or delete files or folders, add a block ```files with one line each: move old/path -> new/path, delete path, or mkdir path. Glazecode does them after writing the files (undo brings everything back), so also update every import or reference to what you moved. Delete only what the request asks to remove.',
  'Plain websites (no framework asked for) must run by opening index.html, with relative links to style.css / script.js.',
];
/** The request may be for anything: the model, not a word list, decides what it takes. */
const KIND_RULE = 'First decide what kind of project this is. When it is not a page for a browser (a phone app, a browser or editor extension, a game mod, a desktop program, firmware, a compiler, machine learning, a server), use the language, files and build tool that are normal for it, with the manifest or project file it needs to run, and leave the website, React and Vite rules below aside. Say in one line how to start it when Glazecode can\'t.';
const VITE_RULES = [
  'Node.js and npm are installed. When the user asks for React (or the project already uses Vite), make a real Vite project:',
  'package.json ({"name", "private": true, "type": "module", "scripts": {"dev": "vite", "build": "vite build", "preview": "vite preview"},',
  '"dependencies": {"react": "^18.3.1", "react-dom": "^18.3.1"}, "devDependencies": {"vite": "^5.4.0", "@vitejs/plugin-react": "^4.3.0"}}),',
  'vite.config.js (with @vitejs/plugin-react), index.html in the project root with <div id="root"></div> and <script type="module" src="/src/main.jsx"></script>,',
  'src/main.jsx, src/App.jsx, src/App.css (src/index.css for global styles), further components in src/components/. Write package.json FIRST.',
  'Glazecode runs npm install and the dev server automatically and opens the preview: never tell the user to run npm commands,',
  'never write node_modules or package-lock.json. When you use a new package, add it to package.json.',
];
const CDN_RULES = [
  'Node.js is NOT installed on this PC, so there is no npm. If the user asks for React, make it run without a build step: index.html loads',
  'https://unpkg.com/react@18/umd/react.development.js, https://unpkg.com/react-dom@18/umd/react-dom.development.js and https://unpkg.com/@babel/standalone/babel.min.js,',
  'then <script type="text/babel" src="App.jsx"></script>. Put all components in App.jsx without import/export (use React.useState etc.) and end it with',
  'ReactDOM.createRoot(document.getElementById("root")).render(<App />);',
];
/**
 * Instructions appended to every chat system prompt (visible in the traffic log). A program in another language
 * gets that language's rules instead of the ones for npm and websites.
 */
const fileRules = (npm, lang = null, small = false) => {
  const at = BASE_RULES.indexOf(EDIT_RULES[0]);
  const base = small ? [...BASE_RULES.slice(0, at), ...WHOLE_RULES, ...BASE_RULES.slice(at + EDIT_RULES.length)].map((l) => l.replace('a change is an edit block.', 'and so is a short one that changes.')) : BASE_RULES;
  return (lang ? [...base.slice(0, -1), langs.rules(lang)] : [...base, KIND_RULE, ...(npm ? VITE_RULES : CDN_RULES)]).join('\n');
};

/**
 * Sent with website work only. Models drift to the same few defaults (one font, a purple gradient, a centred
 * hero over three icon cards, filler slogans); naming those defaults and what to do instead helps small models most.
 */
const designRules = (year = new Date().getFullYear()) => [
  'Website design: the result should look like a small studio designed it for this business, not like a generated template.',
  '- Follow the design direction: only its colours and fonts, defined once (as CSS variables or Tailwind theme values) and used everywhere.',
  '- Fonts: load the chosen Google Fonts with a <link> in index.html unless they are already loaded. Never Inter, Roboto, Arial, Open Sans, Lato, Poppins or plain system fonts. Strong size contrast: hero heading about clamp(2.6rem, 6vw, 5rem) with tight line-height, body 17-18px with line-height 1.6, text lines at most 65ch wide.',
  '- Colour: one dominant colour plus one sharp accent, text contrast at least 4.5:1. No purple-to-blue gradients, no neon, no glow, no gradient text, no glassmorphism. Don\'t fall back to cream with terracotta or near-black with one neon colour either; take the colours from the business.',
  '- Layout: a container of about 1120px, generous space (96-128px between sections on desktop, 64px on phones). Avoid the stock page: centred hero, small pill badge, two buttons and three identical icon cards. Mix layouts instead: a split hero with text on one side and a visual on the other, alternating rows, a list with dividers, an uneven grid, one large quote. Not everything centred.',
  '- Pictures: never use <img> with files or URLs that don\'t exist, and no stock photo links. Make visuals with CSS (shapes, layered gradients, subtle patterns) or simple inline SVG drawn for this business. Where a real photo belongs, put a frame in the palette with a small camera icon and a caption naming the picture that goes there, so the owner knows where to add theirs. Icons are small inline SVG line icons, not emoji.',
  '- Components: buttons with real padding and visible hover and focus states. Vary radius and shadow by importance instead of identical cards everywhere; never cards inside cards. Services are a designed grid or rows, never a plain bullet list.',
  '- Motion: at most one staggered fade-in when the page loads, plus hover transitions. No bouncing, no numbers counting up. Respect prefers-reduced-motion.',
  '- Content: real, specific text for this business in the user\'s language: each service with one useful sentence, opening hours, an address and phone number clearly marked as examples, a contact form with labels. No lorem ipsum, no "Welcome to …", no empty slogans or marketing words ("Elevate", "Unlock", "cutting-edge", "seamless"), no invented statistics or reviews. Buttons say what they do ("Book an appointment"), not "Get started" or "Learn more".',
  '- Also avoid these generated-looking habits: tiny letter-spaced capital labels above every heading, an arrow on every link, emoji in headings, 01/02/03 markers when there is no real order.',
  '- Phones: the header collapses into a menu button that opens and closes, grids become one column, nothing is wider than the screen.',
  `- Footer: © ${year} and the business name.`,
].join('\n');
const FILE_RULES = fileRules(false);

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.cache', '.venv', 'venv', '__pycache__', 'target', 'obj']);
// what game engines make and own: never code to read or write
const ENGINE_DIRS = {
  unity: { when: ['Assets', 'ProjectSettings'], skip: ['Library', 'Temp', 'Logs', 'UserSettings', 'MemoryCaptures'] },
  unreal: { when: (names) => names.some((n) => n.endsWith('.uproject')), skip: ['Binaries', 'Intermediate', 'Saved', 'DerivedDataCache', 'Content'] },
};
const BINARY = /\.(meta|uasset|umap|rbxm|rbxl|png|jpe?g|gif|webp|bmp|tga|psd|ico|icns|wav|mp3|ogg|flac|mp4|mov|fbx|obj|blend|glb|gltf|dae|ttf|otf|woff2?|zip|7z|rar|exe|dll|so|dylib|pdb|lib|a|o|class|jar|pyc|bin|dat|db|sqlite|asset|prefab|mat|anim|controller|physicMaterial|unitypackage)$/i;
/** Up to `max` relative file paths in a folder, for the model's orientation. Binary files and engine caches are left out. */
function listProject(root, max = 150) {
  const fs = require('fs');
  const out = [];
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const names = entries.map((e) => e.name);
    const engine = Object.values(ENGINE_DIRS).filter((x) => (typeof x.when === 'function' ? x.when(names) : x.when.every((n) => names.includes(n)))).flatMap((x) => x.skip);
    for (const e of entries) {
      if (out.length >= max) return;
      if (SKIP.has(e.name) || e.name.startsWith('.') || engine.includes(e.name) || (!e.isDirectory() && BINARY.test(e.name))) continue;
      // .NET puts its builds in bin/Debug and bin/Release; a bin folder with code in it (Dart) stays
      if (e.name === 'bin' && e.isDirectory() && ['Debug', 'Release'].some((d) => fs.existsSync(path.join(dir, e.name, d)))) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r); else out.push(r);
    }
  };
  walk(root, '');
  return out;
}

const STOP = new Set('make me an a the website site web page webpage app application for my our in with please create build of and to on new simple modern nice beautiful mach mir eine einen ein für meine meinen mein die der das und mit bitte erstelle'.split(' '));
/** Folder name from a request: "make me a website for my dental clinic" -> "dental-clinic" */
function slugFromPrompt(text) {
  const words = text.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
  return words.slice(0, 4).join('-').slice(0, 40).replace(/-+$/, '') || 'my-project';
}

/** Parse "html index.html", "html:index.html", "index.html", 'html title="index.html"'. */
function parseInfo(info) {
  const s = (info || '').trim();
  if (!s) return { lang: '', file: '' };
  const titled = s.match(/(?:title|file|path|filename)\s*=\s*"?([^"\s]+)"?/i);
  const colon = s.match(/^(\w+):(\S+)$/);
  if (colon) return { lang: colon[1], file: colon[2] };
  const parts = s.split(/\s+/);
  if (titled) return { lang: parts[0].includes('=') ? '' : parts[0], file: titled[1] };
  if (parts.length === 1) return PATH_RE.test(parts[0]) && parts[0].includes('.') && !/^\w+$/.test(parts[0]) ? { lang: path.extname(parts[0]).slice(1), file: parts[0] } : { lang: parts[0], file: '' };
  return { lang: parts[0], file: PATH_RE.test(parts[1]) ? parts[1] : '' };
}

// A line that is only a file path, the way small models like to label code:
// "src/App.jsx", "**style.css**", "`index.html`", "### File: script.js", "index.html:"
const LABEL_RE = /^\s*(?:#{1,6}\s*)?(?:\d+[.)]\s*)?(?:file(?:name)?\s*:?\s*)?[*_`"']*([\w@.\-/\\]+\.\w{1,10})[*_`"']*\s*:?\s*$/i;
const labelOf = (line) => { const m = (line || '').match(LABEL_RE); return m && PATH_RE.test(m[1]) ? m[1] : ''; };

// "```jsx" / "src/App.jsx" / "```jsx": the path in a block of its own with a second block opened right under it.
// Read as one block labelled with that path. A closing fence never names a language, so that line opens.
const DOUBLE_FENCE = /^([ \t]*)```([\w+#.-]+)[ \t]*\r?\n[ \t]*(?:\/\/[ \t]*)?[*_`"']*([\w@.\-/\\]+\.\w{1,10})[*_`"']*:?[ \t]*\r?\n[ \t]*```([\w+#.-]+)[ \t]*(?=\r?\n|$)/gm;
const mergeFences = (md) => md.replace(DOUBLE_FENCE, (all, indent, a, file, lang) => (PATH_RE.test(file) ? `${indent}\`\`\`${lang} ${file}` : all));

/** A fence line is never part of a code file: drop the ones a model left at the top or bottom. */
function unfence(rel, text) {
  if (/\.(md|mdx|markdown|txt)$/i.test(rel || '')) return text;
  return text.replace(/^(?:[ \t]*```[\w+#.-]*[ \t]*\r?\n)+/, '').replace(/(?:\r?\n[ \t]*```[\w+#.-]*[ \t]*)+\s*$/, (m) => (/\n\s*$/.test(m) ? '\n' : ''));
}

/** All complete code blocks in a markdown answer. */
function codeBlocks(md) {
  const text = mergeFences(md.replace(/^\s*<think>[\s\S]*?<\/think>/, ''));
  const out = [];
  const re = /```([^\n`]*)\n([\s\S]*?)\n?```/g;
  let m, last = 0, pending = '';
  while ((m = re.exec(text))) {
    const b = { ...parseInfo(m[1]), content: m[2] };
    const before = text.slice(last, m.index).trim();
    last = re.lastIndex;
    // a block that holds nothing but a path labels the block after it
    const only = b.content.trim();
    if (!only.includes('\n') && labelOf(only) && !b.file) { pending = labelOf(only); continue; }
    if (!b.file) b.file = (!before && pending) || labelOf(before.split('\n').pop()) || '';
    // the path as the first line inside the block: ```jsx\nsrc/App.jsx\nimport …
    if (!b.file) {
      const nl = b.content.indexOf('\n');
      const first = labelOf(nl < 0 ? '' : b.content.slice(0, nl).replace(/^\s*(\/\/|#|<!--|\/\*)\s*/, '').replace(/\s*(--!?>|\*\/)\s*$/, ''));
      if (first && first.includes('/') || /^\w[\w.-]*\.(html?|css|jsx?|tsx?|json|md)$/i.test(first)) { b.file = first; b.content = b.content.slice(nl + 1); }
    }
    pending = '';
    out.push(b);
  }
  return out;
}

/**
 * Files proposed in an answer. Uses explicit paths; if the model gave none, falls back to
 * index.html / style.css / script.js when there is exactly one block of that language.
 */
/**
 * An earlier answer without the files it wrote: they are on disk and their current content is sent with the
 * project anyway. Sending both would fill a small model's context twice over, and Ollama then drops the oldest
 * text, which is the instructions.
 */
function withoutWrittenFiles(md) {
  const written = new Set(extractFiles(md).map((x) => x.path));
  const changed = (info) => /^\s*(?:edit|append)\b/i.test(info);
  if (!written.size && !/```(?:edit|append)\b|```[^\n`]+\n(?![\s\S]*```)/i.test(md)) return md;
  // an answer that was cut off inside a file: the start of that file is on disk too
  const whole = mergeFences(md).replace(/```edit\b[^\n]*\n(?:\s*<{5,}[\s\S]*?>{5,}[^\n]*\n?)+\s*```/gi, '').replace(/```([^\n`]*)\n(?:(?!```)[\s\S])*$/, (rest, info) => (parseInfo(info).file ? '' : rest));
  return whole.replace(/```([^\n`]*)\n[\s\S]*?\n?```/g, (block, info) => {
    const file = parseInfo(info).file;
    // dropped without a note: small models copy a note like "(wrote App.jsx)" instead of writing the file
    return file && (changed(info) || written.has(normalize(file))) ? '' : block;
  }).replace(/\n{3,}/g, '\n\n');
}

function extractFiles(md) {
  const blocks = codeBlocks(md).filter((b) => !/^(?:edit|append)$/i.test(b.lang));
  let files = blocks.filter((b) => b.file).map((b) => ({ path: normalize(b.file), content: b.content }));
  if (!files.length) {
    const byLang = {};
    for (const b of blocks) { const l = (b.lang || '').toLowerCase(); if (DEFAULT_NAMES[l]) (byLang[DEFAULT_NAMES[l]] = byLang[DEFAULT_NAMES[l]] || []).push(b); }
    files = Object.entries(byLang).filter(([, bs]) => bs.length === 1).map(([name, [b]]) => ({ path: name, content: b.content }));
  }
  // last block wins if the same path appears twice
  const map = new Map();
  for (const f of files) if (f.path) map.set(f.path, f);
  return [...map.values()];
}

function normalize(p) {
  const clean = p.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!clean || path.isAbsolute(clean) || /^[a-zA-Z]:/.test(clean)) return '';
  const norm = path.posix.normalize(clean);
  if (norm.startsWith('..') || norm.includes('/../')) return '';
  return norm;
}

/** Resolve a relative path inside root, refusing anything that escapes it. */
function safeJoin(root, rel) {
  const full = path.resolve(root, rel);
  const r = path.resolve(root);
  if (full !== r && !full.startsWith(r + path.sep)) throw new Error(`Refusing to write outside the project folder: ${rel}`);
  return full;
}

const LOCK = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.sum|poetry\.lock|composer\.lock|Gemfile\.lock)$/;

// a line that declares something: a class, function, method, type or engine macro, in most languages
const DECL = /^\s{0,12}(?:(?:export|default|public|private|protected|internal|static|abstract|final|async|virtual|override|pub(?:\([\w:]+\))?|unsafe|extern|inline|sealed|partial|open|data|local|@\w+(?:\([^)]*\))?)\s+)*(?:(?:function\*?|class|interface|type|enum|struct|union|impl|trait|fn|def|func|module|namespace|record|object|protocol|extension|signal|class_name|extends|UCLASS|USTRUCT|UENUM|UFUNCTION)(?=[\s<(])|const\s+\w+\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>|const\s+\w+\s*=\s*(?:async\s+)?function\b)/;
const METHOD = /^\s{0,12}(?:(?:public|private|protected|internal|static|virtual|override|abstract|final|async|inline|unsafe|sealed|extern|synchronized)\s+)+[\w<>[\],.?*&:\s]*?\b\w+\s*\([^;{}]*\)?\s*(?:\{|=>|$|const|override|throws)/;
// JavaScript: a method of a class has no keyword at all ("async send(text) {")
const CLASS_METHOD = /^ {2,4}(?:(?:static|async|get|set)\s+|\*\s*)*(?!(?:if|for|while|switch|catch|function|return|else|do|with)\b)#?[\w$]+\s*\([^;]*\)\s*\{\s*$/;
const COMMENT = /^\s*(?:\/\/|#(?!\[)|\/?\*|--|;)/;
// C and C++: a declaration without a keyword in front ("void Dash(float Power);" in a header)
const C_DECL = /^\s{0,12}(?!(?:return|else|new|delete|throw|case|goto|if|for|while|switch|sizeof|co_return)\b)(?:virtual\s+|static\s+|inline\s+|explicit\s+)*[\w:<>,]+[\s*&]+[*&]?~?\w+\s*\([^;{}=]*\)\s*(?:const)?\s*(?:override|final)?\s*(?:;|\{|$)/;

/** What a file declares, one line each: the map entry for a file that isn't shown in full. */
function outline(code, max = 30, rel = '') {
  const cish = /\.(c|h|cc|cpp|cxx|hpp|hh)$/i.test(rel);
  const lines = [];
  for (const raw of String(code).split(/\r?\n/)) {
    if (COMMENT.test(raw) || /^\s*module\.exports\b/.test(raw) || !(DECL.test(raw) || METHOD.test(raw) || (cish && C_DECL.test(raw)))) continue;
    lines.push(raw.trim().replace(/\s+/g, ' ').replace(/\s*[{:;]\s*$/, '').slice(0, 120));
  }
  return lines.length > max ? [...lines.slice(0, max), `… ${lines.length - max} more`] : lines;
}

const WORD_STOP = new Set('the and for with that this from into make add fix change update please should would could want need when then also code file files project app function class method feature bug error work works does not have has can will just like some any all one two new old get set use using'.split(' '));
/** The words of a request worth looking for in code: "fix the PlayerController jump" -> playercontroller, player, controller, jump. */
function focusWords(text) {
  const out = new Set();
  for (const w of String(text || '').match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) || []) {
    const parts = w.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase().split(' ');
    for (const p of [w.toLowerCase(), ...parts]) if (p.length >= 3 && !WORD_STOP.has(p)) out.add(p);
  }
  return [...out].slice(0, 40);
}

/** How much a file has to do with the request: named in it, its path, the words it uses. */
function relevance(rel, code, words, text, weight = () => 1) {
  const lower = rel.toLowerCase();
  const base = path.posix.basename(lower);
  const low = code ? code.toLowerCase() : '';
  let score = 0;
  if (text && (text.toLowerCase().includes(base) || text.toLowerCase().includes(lower))) score += 100;
  for (const w of words) {
    if (lower.includes(w)) score += 6 * weight(w);
    if (low) {
      let n = 0;
      let at = low.indexOf(w);
      while (at >= 0 && n < 5) { n++; at = low.indexOf(w, at + w.length); }
      score += n * weight(w);
    }
  }
  // the request names the file without its ending: "the updater" is updater.js
  if (words.includes(base.replace(/\.\w+$/, ''))) score += 40;
  // texts and data mention everything and are rarely what has to change
  if (score < 100 && /\.(md|txt|xml|ya?ml|csv|svg|json)$/i.test(lower)) score *= 0.4;
  if (/(^|\/)(main|index|app|program|lib|mod|game|server)\.\w+$|^(package\.json|cargo\.toml|go\.mod|project\.godot|default\.project\.json)$/i.test(lower)) score += 2;
  return score;
}

/** What a file declares, with line numbers, so the part that matters can be read with READ path from-to. */
function declaredAt(lines, rel) {
  const cish = /\.(c|h|cc|cpp|cxx|hpp|hh)$/i.test(rel);
  return lines.flatMap((l, i) => (!COMMENT.test(l) && (DECL.test(l) || METHOD.test(l) || CLASS_METHOD.test(l) || (cish && C_DECL.test(l)))
    ? [`${String(i + 1).padStart(5)}  ${l.trim().replace(/\s+/g, ' ').replace(/\s*[{:;]\s*$/, '').slice(0, 110)}`] : []));
}

/**
 * The project's text files as labelled code blocks (within a character budget), so the model sees what's on disk.
 * A project too big for the budget gets the files that matter for `focus` (the request) in full, then a map of what
 * every other file declares; the model can ask for more with READ and SEARCH.
 */
/**
 * last: files changed in this request. They come at the end, so the part before them stays the same from answer to
 * answer, and a local model can reuse what it already read instead of reading it all again (minutes on a slow PC).
 */
function projectSnapshot(root, budget = 24000, only = null, focus = '', last = []) {
  const fs = require('fs');
  const list = listProject(root, 4000);
  const code = list.filter((rel) => langs.isCode(rel) && !LOCK.test(rel) && (!only || only.includes(rel)));
  const sizes = new Map(code.map((rel) => { try { return [rel, fs.statSync(path.join(root, rel)).size]; } catch { return [rel, 0]; } }));
  const total = [...sizes.values()].reduce((a, b) => a + b, 0);
  if (only || total + code.length * 20 > budget) return bigSnapshot(root, budget, list, code, sizes, focus);
  let text = '';
  const skipped = [];
  const later = new Set(last);
  for (const rel of [...list.filter((r) => !later.has(r)), ...list.filter((r) => later.has(r))]) {
    if (!langs.isCode(rel) || LOCK.test(rel) || (only && !only.includes(rel))) { skipped.push(rel); continue; }
    let t;
    try { t = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { continue; }
    const block = `\`\`\`${path.extname(rel).slice(1)} ${rel}\n${t.replace(/\n$/, '')}\n\`\`\`\n`;
    if (text.length + block.length > budget) { skipped.push(rel); continue; }
    text += block;
  }
  return { text, list, skipped };
}

function bigSnapshot(root, budget, list, code, sizes, focus) {
  const fs = require('fs');
  const read = (rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return ''; } };
  const words = focusWords(focus);
  // read what is small enough to score by content; a huge repo is scored by path first
  const byPath = code.map((rel) => ({ rel, score: relevance(rel, '', words, focus) }));
  const ranked = (code.length > 800 ? byPath.sort((a, b) => b.score - a.score).slice(0, 800) : byPath)
    .map(({ rel }) => { const c = (sizes.get(rel) || 0) < 400000 ? read(rel) : ''; return { rel, c, low: c.toLowerCase() }; });
  // a word found in every file says little; one found in two files says where to look
  const df = new Map(words.map((w) => [w, ranked.filter((f) => f.low.includes(w) || f.rel.toLowerCase().includes(w)).length]));
  const weight = (w) => (df.get(w) ? Math.log(1 + ranked.length / df.get(w)) : 0);
  for (const f of ranked) f.score = relevance(f.rel, f.c, words, focus, weight);
  ranked.sort((a, b) => b.score - a.score || (sizes.get(a.rel) || 0) - (sizes.get(b.rel) || 0));
  // where the request's rarest words are, line by line: what the model would SEARCH for, already found
  let hits = '';
  const rare = words.filter((w) => w.length >= 4 && df.get(w) && df.get(w) <= Math.max(3, ranked.length * 0.15)).sort((a, b) => df.get(a) - df.get(b)).slice(0, 4);
  for (const w of rare) {
    const lines = [];
    for (const f of ranked) {
      if (!f.low.includes(w)) continue;
      f.c.split(/\r?\n/).forEach((l, i) => { if (lines.length < 8 && l.toLowerCase().includes(w)) lines.push(`${f.rel}:${i + 1}: ${l.trim().slice(0, 140)}`); });
      if (lines.length >= 8) break;
    }
    if (lines.length) hits += `"${w}":\n${lines.join('\n')}\n`;
  }
  if (hits.length > budget * 0.15) hits = `${hits.slice(0, budget * 0.15).replace(/\n[^\n]*$/, '')}\n`;
  let text = hits ? `Where the words of the request appear in the project:\n${hits}\n` : '';
  // the code around those places, when it sits in a file too long to show whole: that part, with line numbers
  const shown = new Set();
  const parts = [];
  for (const w of rare) {
    const f = ranked.filter((x) => x.low.includes(w) && x.c.length > budget * 0.45).sort((x, y) => y.score - x.score)[0];
    if (!f) continue;
    const lines = f.c.split(/\r?\n/);
    const at = lines.findIndex((l) => l.toLowerCase().includes(w) && (DECL.test(l) || METHOD.test(l))) + 1 || lines.findIndex((l) => l.toLowerCase().includes(w)) + 1;
    if (!at || parts.some((p) => p.rel === f.rel && at >= p.from && at <= p.to)) continue;
    // from the declaration above the hit to where its body ends (a line back at its indentation), at most 60 lines
    let from = at;
    while (from > 1 && at - from < 15 && !(DECL.test(lines[from - 1]) || METHOD.test(lines[from - 1]))) from--;
    const indent = (lines[from - 1].match(/^\s*/) || [''])[0].length;
    let to = from;
    while (to < lines.length && to - from < 60) {
      const l = lines[to];
      if (to >= at && l.trim() && (l.match(/^\s*/) || [''])[0].length <= indent) { if (/^\s*([}\])]|end\b|fi\b|done\b)/.test(l)) to++; break; }
      to++;
    }
    // the comment right above it says what it is for
    for (let k = 0; k < 6 && from > 1 && COMMENT.test(lines[from - 2]) && lines[from - 2].trim(); k++) from--;
    const body = lines.slice(from - 1, to);
    const low = body.join('\n').toLowerCase();
    parts.push({ rel: f.rel, from, to, score: rare.reduce((n, x) => n + (low.includes(x) ? 10 + weight(x) : 0), 0) + words.reduce((n, x) => n + (low.includes(x) ? weight(x) : 0), 0) / 10, body: body.map((l, i) => `${String(from + i).padStart(5)}  ${l}`).join('\n') });
  }
  parts.sort((x, y) => y.score - x.score);
  for (const p of parts) {
    const block = `${p.rel}, lines ${p.from}-${p.to} (part of a longer file):\n\`\`\`\n${p.body}\n\`\`\`\n`;
    if (text.length + block.length > budget * 0.4) break;
    text += block;
  }
  // the files that fit the request best but are too long to show: where everything in them is
  for (const f of ranked.slice(0, 3)) {
    if (f.c.length <= budget * 0.45 || !f.score) continue;
    const lines = f.c.split(/\r?\n/);
    const map = declaredAt(lines, f.rel);
    let body = map.join('\n');
    if (body.length > budget * 0.12) body = `${body.slice(0, budget * 0.12).replace(/\n[^\n]*$/, '')}\n…`;
    if (body) text += `${f.rel} has ${lines.length} lines, too long to show whole. What it declares, by line (READ ${f.rel} 120-200 shows those lines):\n${body}\n\n`;
  }
  for (const f of ranked) {
    if (text.length > budget * 0.6) break;
    if (!f.c || (!f.score && text) || f.c.length > budget * 0.45) continue;
    const block = `\`\`\`${path.extname(f.rel).slice(1)} ${f.rel}\n${f.c.replace(/\n$/, '')}\n\`\`\`\n`;
    if (text.length + block.length > budget * 0.7) continue;
    text += block;
    shown.add(f.rel);
  }
  let map = '';
  const mapped = new Set();
  for (const f of ranked) {
    if (shown.has(f.rel)) continue;
    const o = outline(f.c || '', 12, f.rel);
    const entry = `${f.rel}${o.length ? `\n  ${o.join('\n  ')}` : ''}\n`;
    if (text.length + map.length + entry.length > budget) break;
    map += entry;
    mapped.add(f.rel);
  }
  if (map) text += `\nProject map (more files, with what each declares; READ one to see all of it):\n${map}`;
  const skipped = list.filter((rel) => !shown.has(rel) && !mapped.has(rel));
  return { text, list, skipped: skipped.length > 300 ? [...skipped.slice(0, 300), `… and ${skipped.length - 300} more`] : skipped, big: true };
}

// ---------- @-mentions: @src/App.jsx or @src/ in a message brings that file or folder along ----------
/** Folders of the project, from its file list. */
function foldersOf(list) {
  const set = new Set();
  for (const rel of list) { const parts = rel.split('/'); for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/')); }
  return [...set];
}

/** Files and folders for the @ picker, best match first: name starts with it, then name contains it, then path contains it, then letters in order. */
function mentionMatches(list, query, max = 12) {
  const q = String(query || '').toLowerCase().replace(/\\/g, '/');
  const all = [...foldersOf(list).map((rel) => ({ rel, folder: true })), ...list.map((rel) => ({ rel, folder: false }))];
  const score = ({ rel, folder }) => {
    const r = rel.toLowerCase();
    const name = r.split('/').pop();
    const depth = rel.split('/').length;
    if (!q) return folder ? 100 - depth * 10 : 60 - depth * 10;
    if (name === q) return 300;
    if (name.startsWith(q)) return 250 - name.length / 100;
    if (name.includes(q)) return 200 - name.length / 100;
    if (r.startsWith(q)) return 180;
    if (r.includes(q)) return 150 - r.length / 1000;
    let i = 0;
    for (const ch of r) if (ch === q[i]) i++;
    return i === q.length ? 100 - r.length / 100 : -1;
  };
  return all.map((x) => ({ ...x, s: score(x) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s || a.rel.localeCompare(b.rel)).slice(0, max).map(({ rel, folder }) => ({ rel, folder }));
}

/** The files and folders a message names with @, as they exist in the project. */
function mentions(text, list) {
  const files = new Set(list);
  const folders = new Set(foldersOf(list));
  const out = [];
  for (const m of String(text || '').matchAll(/(?:^|[\s(])@(?:"([^"]+)"|([^\s"]+))/g)) {
    const raw = normalize((m[1] || m[2]).replace(/[.,;:!?)]+$/, '').replace(/\/+$/, ''));
    if (!raw) continue;
    let hit = files.has(raw) ? { rel: raw, folder: false } : folders.has(raw) ? { rel: raw, folder: true } : null;
    if (!hit) {
      const same = list.filter((f) => path.posix.basename(f) === raw);
      if (same.length === 1) hit = { rel: same[0], folder: false };
    }
    if (hit && !out.some((x) => x.rel === hit.rel)) out.push(hit);
  }
  return out.slice(0, 10);
}

/** The text of what was mentioned: whole files; a folder's files smallest first, then a list of the rest. */
function mentionText(root, items, list, budget = 24000) {
  const fs = require('fs');
  const read = (rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } };
  const parts = [];
  let left = budget;
  for (const it of items) {
    if (!it.folder) {
      const c = read(it.rel);
      if (c == null) continue;
      const body = c.length > left ? `${c.slice(0, Math.max(0, left))}\n… (the rest of this file is left out)` : c;
      parts.push(`File ${it.rel}:\n\`\`\`\n${body}\n\`\`\``);
      left -= body.length;
      continue;
    }
    const inside = list.filter((f) => f.startsWith(`${it.rel}/`) && !LOCK.test(f));
    const sized = inside.map((rel) => ({ rel, text: langs.isCode(rel) || /\.(md|txt|json|ya?ml|toml|html|css|xml|ini|cfg)$/i.test(rel) ? read(rel) : null }));
    const shown = [];
    for (const f of sized.filter((x) => x.text != null).sort((a, b) => a.text.length - b.text.length)) {
      if (f.text.length > left) break;
      parts.push(`File ${f.rel}:\n\`\`\`\n${f.text}\n\`\`\``);
      left -= f.text.length;
      shown.push(f.rel);
    }
    const rest = inside.filter((rel) => !shown.includes(rel));
    parts.push(`Folder ${it.rel}/ has ${inside.length} file${inside.length === 1 ? '' : 's'}${rest.length ? `; not shown above (ask with READ if you need one):\n${rest.slice(0, 200).join('\n')}` : ', all shown above.'}`);
  }
  return parts.join('\n\n');
}

// ---------- the project's own rules for the AI ----------
const RULE_FILES = ['.glazecode/rules.md', 'AGENTS.md', '.cursorrules', '.github/copilot-instructions.md'];
const RULES_TEMPLATE = `# Rules for this project

Glazecode's AI follows what you write here in every chat, plan and Ctrl+I edit in this folder.
Write it like notes for a new teammate. Delete this paragraph and the examples you don't want.

<!--
Examples:
- The game is made in Unity 2022 with the new Input System. Never use Input.GetAxis.
- Python 3.12, type hints everywhere, tests with pytest in tests/.
- Keep answers short. Don't add comments that only repeat the code.
- Never change anything in vendor/.
-->
`;

/**
 * Instructions the project gives the AI: .glazecode/rules.md, or the files other editors use for the same thing
 * (AGENTS.md, Cursor's .cursorrules and .cursor/rules/, Copilot's instructions), so they carry over.
 */
function projectRules(root, budget = 6000) {
  if (!root) return { text: '', from: [] };
  const fs = require('fs');
  const found = [];
  const add = (rel) => {
    let t = '';
    try { t = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return; }
    t = t.replace(/^---\r?\n[\s\S]*?\r?\n---\s*\n/, '').replace(/<!--[\s\S]*?-->/g, '').trim();
    if (rel === '.glazecode/rules.md') t = t.replace(/^# Rules for this project[ \t]*\r?\n(?:[ \t]*\r?\n)*Glazecode's AI follows[\s\S]*?you don't want\.[ \t]*/m, '').replace(/\n{3,}/g, '\n\n').trim();
    if (t) found.push({ rel, text: t });
  };
  RULE_FILES.forEach(add);
  try { fs.readdirSync(path.join(root, '.cursor', 'rules')).filter((n) => /\.mdc?$/.test(n)).sort().forEach((n) => add(`.cursor/rules/${n}`)); } catch { /* none */ }
  let text = '';
  const from = [];
  for (const f of found) {
    if (text.length >= budget) break;
    text += `${text ? '\n\n' : ''}${found.length > 1 ? `From ${f.rel}:\n` : ''}${f.text.slice(0, budget - text.length)}`;
    from.push(f.rel);
  }
  return { text, from };
}

/** What the system prompt says about the rules, or ''. */
function rulesPrompt(root) {
  const r = projectRules(root);
  return r.text ? `\n\nThis project's own rules (${r.from.join(', ')}). Follow them; where they disagree with the general rules above, they win:\n${r.text}` : '';
}

// ---------- moving, renaming and deleting: a ```files block in the answer ----------
/** [{ op: 'move', from, to } | { op: 'delete', path } | { op: 'mkdir', path }] from the answer's files blocks. */
function fileOps(md) {
  const out = [];
  const text = String(md || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  for (const b of text.matchAll(/```files[ \t]*\r?\n([\s\S]*?)```/g)) {
    for (const raw of b[1].split(/\r?\n/)) {
      const line = raw.trim().replace(/^[-*]\s+/, '');
      let m;
      if ((m = line.match(/^(?:move|rename|mv)\s+(.+?)\s*(?:->|→|=>|\s to\s)\s*(.+)$/i))) {
        const from = normalize(m[1].replace(/[`"']/g, ''));
        const to = normalize(m[2].replace(/[`"']/g, ''));
        if (from && to && from !== to) out.push({ op: 'move', from, to });
      } else if ((m = line.match(/^(?:delete|remove|rm)\s+(.+)$/i))) {
        const p = normalize(m[1].replace(/[`"']/g, '').replace(/\/$/, ''));
        if (p && p !== '.') out.push({ op: 'delete', path: p });
      } else if ((m = line.match(/^(?:mkdir|create folder|new folder)\s+(.+)$/i))) {
        const p = normalize(m[1].replace(/[`"']/g, '').replace(/\/$/, ''));
        if (p) out.push({ op: 'mkdir', path: p });
      }
    }
  }
  return out.slice(0, 100);
}

// ---------- READ and SEARCH: the model asks for more of a big project before it changes it ----------
/** "READ src/a.js", "SEARCH useInventory" and "DOCS zod object" lines in an answer (outside code blocks), at most 8. */
function lookups(md) {
  const prose = String(md || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/```[\s\S]*?(```|$)/g, '');
  const out = [];
  for (const m of prose.matchAll(/^[ \t>*-]*(READ|SEARCH|DOCS)\s*:?\s+[`"']?(.+?)[`"']?\s*$/gm)) {
    const what = m[2].trim();
    if (what && !out.some((x) => x.type === m[1].toLowerCase() && x.what === what)) out.push({ type: m[1].toLowerCase(), what });
  }
  return out.slice(0, 8);
}

/** The answers to those lookups, as one message: whole files for READ, matching lines for SEARCH. */
function lookUp(root, asks, budget = 40000) {
  const fs = require('fs');
  const list = listProject(root, 4000);
  const code = list.filter((rel) => langs.isCode(rel) && !LOCK.test(rel));
  let text = '';
  const names = [];
  for (const a of asks.filter((x) => x.type !== 'docs')) { // documentation comes from docs.js
    if (a.type === 'read') {
      // "READ src/a.js 120-180" (or src/a.js:120-180, "lines 120 to 180") reads part of a long file
      let range = a.what.match(/^(.+?)(?:\s*[: ]\s*|\s+lines?\s+)(\d+)\s*(?:-|–|to|\.\.)\s*(\d+)\s*$/i);
      // "READ src/a.js 51: return …" copies a search result: the file at the start, and around that line
      const lead = !range && !list.includes(normalize(a.what)) ? a.what.match(/^([\w@.\/\\-]+\.\w+)(?:\s*[: ]\s*(\d+)\b)?/) : null;
      if (lead && lead[2]) range = [a.what, lead[1], String(Math.max(1, +lead[2] - 20)), String(+lead[2] + 40)];
      const want = normalize(range ? range[1] : lead ? lead[1] : a.what);
      const rel = list.includes(want) ? want : (() => { const same = list.filter((f) => path.posix.basename(f) === path.posix.basename(want)); return same.length === 1 ? same[0] : ''; })();
      if (!rel) { text += `READ ${a.what}: there is no such file in the project.\n\n`; names.push(`${a.what} (not found)`); continue; }
      let c = '';
      try { c = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { /* gone */ }
      const room = Math.max(1500, budget - text.length);
      const lines = c.replace(/\n$/, '').split(/\r?\n/);
      const numbered = (from, to) => lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(5)}  ${l}`).join('\n');
      if (range) {
        let from = Math.max(1, +range[2]);
        if (from > lines.length) { text += `${rel} has only ${lines.length} lines. `; from = Math.max(1, lines.length - Math.min(80, +range[3] - +range[2] + 20)); range[3] = lines.length; }
        let to = Math.min(lines.length, Math.max(from, +range[3]));
        while (to > from && numbered(from, to).length > room) to = from + Math.floor((to - from) * 0.7);
        text += `${rel} lines ${from}-${to} of ${lines.length}:\n\`\`\`\n${numbered(from, to)}\n\`\`\`\n\n`;
        names.push(`${rel} ${from}-${to}`);
      } else if (c.length <= room) {
        text += `\`\`\`${path.extname(rel).slice(1)} ${rel}\n${c.replace(/\n$/, '')}\n\`\`\`\n\n`;
        names.push(rel);
      } else {
        // too long to read whole: where everything is, by line, so the model can read the part it needs
        let shown = declaredAt(lines, rel).join('\n');
        if (shown.length > room * 0.8) shown = `${shown.slice(0, room * 0.8).replace(/\n[^\n]*$/, '')}\n…`;
        text += `${rel} has ${lines.length} lines, too long to show whole. What it declares, by line (READ ${rel} 120-200 shows those lines):\n${shown}\n\n`;
        names.push(`${rel} (outline)`);
      }
    } else {
      const q = a.what.toLowerCase();
      const hits = [];
      for (const rel of code) {
        if (hits.length >= 60) break;
        let c = '';
        try { c = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { continue; }
        if (!c.toLowerCase().includes(q)) continue;
        c.split(/\r?\n/).forEach((line, i) => { if (hits.length < 60 && line.toLowerCase().includes(q)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 160)}`); });
      }
      text += `SEARCH ${a.what}: ${hits.length ? `\n${hits.join('\n')}` : 'found nowhere in the project.'}\n\n`;
      names.push(`"${a.what}" (${hits.length} found)`);
    }
    if (text.length > budget) break;
  }
  return { text: text.trim(), names };
}

/**
 * Where a model that got stuck repeating itself started the loop (the same piece of text, 8 or more times in a row,
 * over 4000 characters), or -1. Real repetition, like an empty row in a tile map, stays far below that.
 */
function loopStart(text) {
  const t = String(text || '');
  const end = t.length;
  for (let len = 3; len <= 300 && end >= 4000; len++) {
    const unit = t.slice(end - len);
    let n = 1;
    while (n * len < end && t.slice(end - (n + 1) * len, end - n * len) === unit) n++;
    if (n >= 8 && n * len >= 4000) return end - n * len + len;
  }
  // the same with only the numbers counting up: if (d === 1) …; if (d === 2) …; on and on, also inside one line
  // every number becomes one 0, so 9, 10 and 100 look alike; back maps a place in it to the place in the answer
  const back = [];
  let counted = '';
  for (const m of t.matchAll(/\d+|\D+/g)) {
    if (/^\d/.test(m[0])) { back.push(m.index); counted += '0'; } else { for (let i = 0; i < m[0].length; i++) back.push(m.index + i); counted += m[0]; }
  }
  back.push(end);
  const shown = (i) => back[Math.max(0, Math.min(i, back.length - 1))];
  if (counted !== t && end >= 3000) {
    const end = counted.length;
    for (let len = 12; len <= 200; len++) {
      const unit = counted.slice(end - len);
      let n = 1;
      while (n * len < end && counted.slice(end - (n + 1) * len, end - n * len) === unit) n++;
      if (n >= 12 && n * len >= 1500 && /[a-z]{2}/i.test(unit)) return shown(end - n * len + len);
    }
    // the counting ends anywhere in the unit, so look from every place the newest unit could start
    for (let len = 12; len <= 200; len++) {
      for (let cut = 1; cut < Math.min(len, 60); cut++) {
        const stop = end - cut;
        const unit = counted.slice(stop - len, stop);
        let n = 1;
        while (n * len < stop && counted.slice(stop - (n + 1) * len, stop - n * len) === unit) n++;
        if (n >= 12 && n * len >= 1500 && /[a-z]{2}/i.test(unit)) return shown(stop - n * len + len);
      }
    }
  }
  // several whole lines in turn, over and over (a list that starts again from the top)
  const at = t.lastIndexOf('\n') + 1;
  const lines = t.slice(0, at).split('\n').slice(0, -1);
  for (let p = 2; p <= 40 && p * 5 <= lines.length; p++) {
    const same = (k) => { for (let i = 1; i <= p; i++) if (lines[lines.length - i] !== lines[lines.length - i - k * p]) return false; return true; };
    const unit = lines.slice(-p).join('\n').length + 1;
    if (unit < 100 || !lines.slice(-p).some((l) => /[a-z]{3,}.*\s.*[a-z]{3,}/i.test(l)) || !same(1)) continue;
    let n = 2;
    while ((n + 1) * p <= lines.length && same(n)) n++;
    if (n >= 5) return at - n * unit + unit;
  }
  return -1;
}

/** Where a ```remember block starts that goes on and on (small models list everything there), or -1. Only a few facts belong in it. */
function endlessNotes(text) {
  const at = String(text || '').lastIndexOf('```remember');
  const rest = at < 0 ? '' : text.slice(at + 3);
  return at >= 0 && !rest.includes('```') && rest.split('\n').length > 9 ? at : -1;
}

/** An answer that was stopped while it repeated itself: without the open notes at its end, and whether all its files are complete. */
function untilLoop(reply) {
  const at = reply.lastIndexOf('```remember');
  const text = (at >= 0 && !reply.slice(at + 3).includes('```') ? reply.slice(0, at) : reply).trimEnd();
  const fences = (text.match(/^[ \t]*```/gm) || []).length;
  return { text, whole: fences > 0 && fences % 2 === 0 };
}

module.exports = { WHOLE_LINES, endlessNotes, untilLoop, mentionMatches, mentions, mentionText, projectRules, rulesPrompt, RULES_TEMPLATE, loopStart, fileOps, lookups, lookUp, outline, focusWords, LOCK, projectSnapshot, fileRules, designRules, withoutWrittenFiles, listProject, slugFromPrompt, FILE_RULES, parseInfo, codeBlocks, extractFiles, mergeFences, unfence, normalize, safeJoin };
