// Step-by-step mode: big requests are first split into a short plan, then built one small step at a time.
// Small steps keep every reply short, which matters for slow self-hosted models and dropped connections.
'use strict';

const BUILD = /\b(make|making|build|building|create|creating|generate|code|coding|write|writing|develop|developing|design|set ?up|want|need|would like|erstell\w*|mach\w*|bau\w*|programmier\w*|entwickl\w*|möchte|brauche|will|sprav\w*|urob\w*|vytvor\w*|naprogramuj\w*|chcem|chcel\w*|potrebujem|chci|potřebuj\w*|vytvoř\w*|zrób|zrob\w*|stwórz|chcę|potrzebuj\w*)(?=\s|$|[,.!])/i;
const THING = /\b(web ?site|site|web ?app|app|application|page|landing|portfolio|shop|store|game|dashboard|blog|project|tool|clone|program|software|script|cli|bot|api|server|backend|library|webseite|seite|spiel|anwendung|projekt|programm|skript|aplikáci\w*|program\w*)\b/i;
const QUESTION = /^\s*(what|why|how|when|where|who|which|is|are|can|could|does|do|explain|was|warum|wie|wann|wo|wer|welche|erkl\w*)\b[^]*\?\s*$/i;

/**
 * Should this message be planned first?
 * mode: 'auto' | 'always' | 'off'. projectFiles: how many files the project already has.
 */
function needsPlan(text, { mode = 'auto', projectFiles = 0 } = {}) {
  const t = String(text || '').trim();
  if (mode === 'off' || t.split(/\s+/).length < 4 || QUESTION.test(t)) return false;
  if (mode === 'always') return true;
  if (t.length > 400) return true; // a long, detailed request
  // a website in a new project, however it is asked for ("i want a dog shop", "web pre pekáreň")
  if (isWebsite(t) && projectFiles < 3) return true;
  return BUILD.test(t) && THING.test(t) && projectFiles < 3; // "make a website about dogs" in a new project
}

const PLANNER_PROMPT = `You plan work for a coding agent that writes project files.
Split the user's request into 2 to 6 small steps that are built one after another.
Rules:
- Each step is small: at most about 2 files or 150 lines of code.
- Every step leaves the project working, so it can be previewed after each step.
- Step 1 sets up the skeleton: the files the project needs to build and run, and a minimal entry point (for React/Vite: package.json, index.html, vite.config, the entry file and a minimal App).
- Later steps each add one working part (a feature, a command, a screen, a section, styling, interactivity).
Reply with ONLY a numbered list, one short line per step (imperative, at most 15 words). No code, no headings, no explanations.`;

const WEB = /(\b(web ?site|site|landing|page|homepage|portfolio|shop|store|blog|webseite|seite|web|strona|stron\S*)\b|web\s?str[aá]nk|str[aá]nk[uyaie]|webov)/i;
const NOT_WEB = /\b(game|spiel|dashboard|calculator|rechner|cli|api|bot|script)\b/i;
// "no web", "not a website", "without a web page", "nie web", "keine webseite": the word is there, but it's what the user doesn't want
const NO = /(^|[^\p{L}])(?:no|not|non|without|instead of|rather than|(?:don'?t|do not) (?:want|need|make|build|create)|nie|ne|bez|žiadn\p{L}*|žádn\p{L}*|żadn\p{L}*|nechce\p{L}*|nechci|kein\p{L}*|nicht|ohne)(?:\s+(?:a|an|the|any|in|on|as|to|be|it|for|je|ein\p{L}*|im|auf))*[\s-]+(?:web(?!\s?(?:fonts?|search|sockets?|hooks?|workers?|storage))[\p{L}]*(?:[\s-](?:sites?|pages?|apps?|shops?|ui|based|str[aá]n\p{L}*))?|sites?|homepage|stron\p{L}*|str[aá]nk\p{L}*)(?!\p{L})/giu;
const wanted = (text) => String(text || '').replace(/’/g, "'").replace(NO, '$1 ');
/** A request for a website (not a game or a tool), where the look matters most. */
function isWebsite(text) { const t = wanted(text); return WEB.test(t) && !NOT_WEB.test(t); }
/** The user says in so many words that it must not be a website. */
function noWebsite(text) { const t = String(text || '').replace(/’/g, "'"); return wanted(t) !== t && !WEB.test(wanted(t)); }

/** Steps from a numbered (or bulleted) list in the model's reply. */
function parsePlan(text) {
  const steps = [];
  const clean = String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  for (const line of clean.split('\n')) {
    const m = line.match(/^\s*(?:\d+[.):]|[-*•]|step\s*\d+[.:)]?)\s+(.+?)\s*$/i);
    if (!m) continue;
    const s = m[1].replace(/\*\*|__|`/g, '').replace(/^step\s*\d+\s*[:.-]\s*/i, '').trim();
    if (s.length > 2) steps.push(s.length > 140 ? s.slice(0, 137) + '…' : s);
  }
  return steps.slice(0, 8);
}

/** The instruction sent to the model for step i (0-based). */
function stepPrompt(goal, steps, i) {
  const list = steps.map((s, k) => `${k + 1}. ${s}${k < i ? '  (done)' : k === i ? '  <- now' : ''}`).join('\n');
  return `We are building this step by step: "${goal}"

Plan:
${list}

Do ONLY step ${i + 1} of ${steps.length} now: ${steps[i]}
Earlier steps are done and their files are on disk (see the project files in the system message). Keep everything that already works.
Reply with one short sentence, then the COMPLETE content of every file you create or change, each in a code block labelled with its path.${i === steps.length - 1 ? ' This is the last step: make sure the whole project works.' : ''}`;
}

function stepLabel(steps, i) {
  return `Step ${i + 1}/${steps.length} · ${steps[i]}`;
}

module.exports = { needsPlan, PLANNER_PROMPT, isWebsite, noWebsite, parsePlan, stepPrompt, stepLabel };
