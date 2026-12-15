// Turns code blocks in a chat answer into files on disk.
// The model is asked to label each file's code block with its path: ```html index.html
// Writing always stays inside one project folder; paths that try to escape it are refused.
const path = require('path');

const PATH_RE = /^[\w@.\-/\\ ]+\.[\w]+$/;
const DEFAULT_NAMES = { html: 'index.html', css: 'style.css', js: 'script.js', javascript: 'script.js' };

/** Instructions appended to every chat system prompt (visible in the traffic log). */
const BASE_RULES = [
  'You work like a coding agent inside the editor. Glazecode writes every file you output straight into the user\'s project and shows it live in the editor, so:',
  '1) Start with ONE short sentence saying what you will do (in the user\'s language).',
  '2) Then output each file as a fenced code block whose info string is the language and the relative path, e.g. ```html index.html  or  ```jsx src/App.jsx. Always the COMPLETE file content, never "..." or placeholders.',
  '3) After the files, give at most 3 short lines on what you did and what to try next. Do not explain the code line by line and do not repeat file contents.',
  'Never use absolute paths or "..". Only label code blocks with a path for files you want written.',
  'Never write a note such as "(wrote src/App.jsx)" or "rest unchanged" instead of a file: every file you create or change is written out in full.',
  'Plain websites (no framework asked for) must run by opening index.html, with relative links to style.css / script.js.',
];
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
/** Instructions appended to every chat system prompt (visible in the traffic log). */
const fileRules = (npm) => [...BASE_RULES, ...(npm ? VITE_RULES : CDN_RULES)].join('\n');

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

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.cache', '.venv', '__pycache__']);
/** Up to `max` relative file paths in a folder, for the model's orientation. */
function listProject(root, max = 150) {
  const fs = require('fs');
  const out = [];
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= max) return;
      if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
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
  if (!written.size) return md;
  return mergeFences(md).replace(/```([^\n`]*)\n[\s\S]*?\n?```/g, (block, info) => {
    const file = parseInfo(info).file;
    // dropped without a note: small models copy a note like "(wrote App.jsx)" instead of writing the file
    return file && written.has(normalize(file)) ? '' : block;
  }).replace(/\n{3,}/g, '\n\n');
}

function extractFiles(md) {
  const blocks = codeBlocks(md);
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

const TEXT_EXT = /\.(html?|css|scss|jsx?|tsx?|mjs|cjs|json|md|vue|svelte|py|txt)$/i;
/** The project's text files as labelled code blocks (within a character budget), so the model sees what's on disk. */
function projectSnapshot(root, budget = 24000, only = null) {
  const fs = require('fs');
  const list = listProject(root, 150);
  let text = '';
  const skipped = [];
  for (const rel of list) {
    if (!TEXT_EXT.test(rel) || /(^|\/)package-lock\.json$/.test(rel) || (only && !only.includes(rel))) { skipped.push(rel); continue; }
    let t;
    try { t = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { continue; }
    const block = `\`\`\`${path.extname(rel).slice(1)} ${rel}\n${t.replace(/\n$/, '')}\n\`\`\`\n`;
    if (text.length + block.length > budget) { skipped.push(rel); continue; }
    text += block;
  }
  return { text, list, skipped };
}

module.exports = { projectSnapshot, fileRules, designRules, withoutWrittenFiles, listProject, slugFromPrompt, FILE_RULES, parseInfo, codeBlocks, extractFiles, mergeFences, unfence, normalize, safeJoin };
