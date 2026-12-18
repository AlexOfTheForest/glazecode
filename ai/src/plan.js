// Step-by-step mode: big requests are first split into a short plan, then built one small step at a time.
// Small steps keep every reply short, which matters for slow self-hosted models and dropped connections.
'use strict';

const BUILD = /\b(make|making|build|building|create|creating|generate|code|coding|write|writing|develop|developing|design|set ?up|want|need|would like|erstell\w*|mach\w*|bau\w*|programmier\w*|entwickl\w*|möchte|brauche|will|sprav\w*|urob\w*|vytvor\w*|naprogramuj\w*|chcem|chcel\w*|potrebujem|chci|potřebuj\w*|vytvoř\w*|zrób|zrob\w*|stwórz|chcę|potrzebuj\w*)(?=\s|$|[,.!])/i;
const THING = /\b(web ?site|site|web ?app|app|application|page|landing|portfolio|shop|store|game|dashboard|blog|project|tool|clone|program|software|script|cli|bot|api|server|backend|library|engine|kernel|extension|plug-?in|add-?on|mod|compiler|interpreter|simulator|emulator|player|system|platform|model|crm|firmware|station|webseite|seite|spiel|anwendung|projekt|programm|skript|aplikáci\w*|program\w*)\b/i;
const CHANGE = /\b(add|build|implement|create|rewrite|refactor|migrate|convert|port|integrate|introduce|support|replace|split|redesign|baue?|erstelle?|pridaj|vytvor|prerob|dodaj|přidej)(?=\s|$)/i;
const BIG = /\b(log ?in|sign ?(?:in|up)|auth\w*|accounts?|database|payments?|checkout|multi-?player|themes?|dark mode|light mode|translations?|locali[sz]ation|i18n|sync\w*|plugins?|api|backend|dashboard|editor|admin|notifications?|search engine|offline|undo|import(?:er|ing)?|export(?:er|ing)?|settings (?:page|screen)|tests)\b/i;
const QUESTION = /^\s*(what|why|how|when|where|who|which|is|are|can|could|does|do|explain|was|warum|wie|wann|wo|wer|welche|erkl\w*)\b[^]*\?\s*$/i;

// asks for a change without saying what: "make it better", "fix it", "it doesnt work", "urob to krajšie"
const VAGUE = /\b(better|nicer|cooler|improve|fix (?:it|this|that|everything)|broken|(?:does ?n.?t|not|isn.?t) work\w*|finish (?:it|this)|something|stuff|more professional|besser|schöner|reparier\w*|funktioniert nicht|lepš\w*|krajš\w*|oprav to|nefunguje|lepiej|ładniej|napraw to|nie działa)(?=\s|$|[,.!])/i;
/** Too little to go on: the AI has to work out what is meant before it changes anything. */
function vague(text) {
  const t = String(text || '').trim();
  return t.split(/\s+/).length <= 12 && VAGUE.test(t) && !/[\w-]+\.\w{1,5}\b|[{}();=]|error:/i.test(t);
}

const ONE_FILE = /\b(?:just|only|single|one|nur|eine?|jeden|iba)\s+(?:(?:an?|one|single|eine?|jeden)\s+)*(?:html\s+|js\s+)?(?:file\b|datei\b|s[uú]bor|[\w-]+\.(?:html?|js|py)\b)/i;
/** Names files or code, or says a lot: there is nothing to ask, and small models ask anyway when they are allowed to. */
const precise = (text) => /(?<![\w.])(?!(?:node|next|nuxt|vue|react|three|express)\.js\b)[\w-]+\.(?:[cm]?[jt]sx?|py|rs|go|cs?|h|cpp|java|kt|php|rb|swift|dart|lua|html?|s?css|json|ya?ml|toml|md|sql|vue|svelte)\b|\w\([^)\s]*\)|[{}=]/i.test(String(text || '')) || String(text || '').trim().split(/\s+/).length > 40;

/** The one file the user wants everything in ("just one index.html"), or ''. */
const oneFile = (text) => { const m = String(text || '').match(ONE_FILE); return m ? (m[0].match(/[\w-]+\.(?:html?|js|py)$/i) || ['one file'])[0] : ''; };
const FILE_NAME = /(?<![\w.])(?!(?:node|next|nuxt|vue|react|three|express)\.js\b)[\w-]+\.(?:[cm]?[jt]sx?|py|rs|go|cs?|cpp|java|kt|php|rb|swift|dart|lua|html?)\b/gi;

/**
 * Should this message be planned first?
 * mode: 'auto' | 'always' | 'off'. projectFiles: how many files the project already has.
 */
function needsPlan(text, { mode = 'auto', projectFiles = 0, small = false } = {}) {
  const t = String(text || '').trim();
  if (mode === 'off' || QUESTION.test(t)) return false;
  if (projectFiles >= 3 && vague(t)) return true;
  if (projectFiles < 3 && t.length <= 400 && ONE_FILE.test(t)) return false; // "just one index.html": nothing to split
  if (projectFiles < 3 && t.split(/\s+/).length < 4) return BUILD.test(t) && THING.test(t); // "make a game"
  if (t.split(/\s+/).length < 4) return false;
  if (mode === 'always') return true;
  // one file and what it has to do: that is the plan already. Small models lose the thread in a plan, so a clear request is enough.
  if (precise(t) && !isWebsite(t) && (small || (projectFiles < 3 && t.length <= 900 && new Set((t.match(FILE_NAME) || []).map((f) => f.toLowerCase())).size === 1))) return false;
  if (t.length > 400) return true; // a long, detailed request
  // a website in a new project, however it is asked for ("i want a dog shop", "web pre pekáreň")
  if (isWebsite(t) && projectFiles < 3) return true;
  if (projectFiles < 3) return BUILD.test(t) && THING.test(t); // "make a website about dogs" in a new project
  // in a project that is already there: something new that touches several places, or several things at once
  return CHANGE.test(t) && (BIG.test(t) || (t.match(/,|\s(?:and|und|a|plus)\s/gi) || []).length >= 2);
}

/**
 * A weak request still has to lead to a good result: the planner first writes down what is really wanted, and asks
 * only when a wrong guess would waste the work. `ask` is off once the user has answered.
 */
const understand = (ask) => `The request may be short, vague or full of typos. Work out what the user really wants, and decide what they left open the way an expert would decide it for them. Stay with what they asked for: fill gaps, don't add wishes of your own.
${ask ? `Only when a wrong guess would waste the whole work, and neither the request nor the project answers it, reply with ONLY 1 to 3 lines like this and nothing else:
ASK <question> | <answer> | <another answer>
(a short question in the user's language, then 2 to 4 short answers, the one you would pick first). Never ask about details, looks, names or technology you can choose yourself. Most requests need no question.
Otherwise start` : 'Do not ask anything. Start'} with "Brief:" and 3 to 7 short lines, each beginning with "- ": what it is and who uses it, what it has to do, and what you decided for the user. Then write "Steps:" and the steps as described above. Write the brief in the user's language.`;

/** The questions in a planner's reply: [{ q, options }]. */
function parseAsk(text) {
  const out = [];
  for (const m of String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').matchAll(/^[ \t>*-]*\**ASK\**\s*:?\s+(.+?)\s*$/gm)) {
    const [q, ...options] = m[1].split('|').map((s) => s.replace(/\*\*|`/g, '').trim()).filter(Boolean);
    if (q && ![q, ...options].some((s) => /^<.*>$/.test(s))) out.push({ q: q.slice(0, 200), options: options.slice(0, 4).map((o) => o.slice(0, 80)) });
  }
  return out.slice(0, 3);
}

/** A planner's reply as { brief: [lines], rest }, rest being the part with the steps. */
function splitBrief(text) {
  const t = String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  const at = t.search(/^[ \t#*]*brief\b[ \t*]*:?/im);
  if (at < 0) { const s = t.match(/^[ \t#*]*steps\b[ \t*]*:?[ \t*]*$/im); return { brief: [], rest: s ? t.slice(s.index + s[0].length) : t }; }
  const body = t.slice(at).replace(/^[ \t#*]*brief\b[ \t*]*:?\**/i, '');
  const steps = body.match(/^[ \t#*]*(?:steps|plan)\b[ \t*]*:?[ \t*]*$/im);
  const first = body.match(/^[ \t]*1[.)]\s/m);
  const cut = steps ? steps.index : first ? first.index : body.length;
  const brief = body.slice(0, cut).split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/\*\*/g, '').trim()).filter((l) => l.length > 2).slice(0, 8).map((l) => l.slice(0, 300));
  return { brief, rest: steps ? body.slice(cut + steps[0].length) : body.slice(cut) };
}

/** For a project that is already there: the planner reads the code first, and every step says how to see that it is done. */
const PLANNER_EXISTING = `You plan a change to an existing project for a coding agent. The project's files are below.
First understand how the project does things now. If you need code that is not shown, reply with ONLY lines "READ path/to/file", "READ path/to/file 120-200" or "SEARCH some text" (up to 8); you get it and then plan.
Then split the work into 1 to 8 steps that are built one after another.
Rules:
- Name the real files, functions and settings each step changes. Reuse what the project already has; never plan a second way to do the same thing.
- Every step leaves the project working. Only what the request asks for, no extra cleanup.
- If the project has tests, the step that adds behaviour also adds its test.
- If the change is small, one step is right. Never spread the functions of one new file over several steps.
The steps are a numbered list, one line per step: what to do (at most 30 words), then "| done when:" and one thing that can be checked. Example:
1. Add a retry to download() in src/net.js | done when: a failed download is tried 3 times before the error shows
No code and no explanations in the steps.`;

const PLANNER_PROMPT = `You plan work for a coding agent that writes project files.
Split the user's request into 2 to 6 small steps that are built one after another.
Rules:
- Each step is small: at most about 2 files or 150 lines of code. One step writes a file with everything in it: never spread the functions of one file over several steps. A small program is 1 or 2 steps.
- No step only for testing or running: that happens by itself.
- Every step leaves the project working, so it can be previewed after each step.
- Step 1 sets up the skeleton: the files the project needs to build and run, and a minimal entry point (for React/Vite: package.json, index.html, vite.config, the entry file and a minimal App).
- Later steps each add one working part (a feature, a command, a screen, a section, styling, interactivity).
The steps are a numbered list, one short line per step (imperative, at most 15 words). No code and no explanations in the steps.`;

const WEB = /(\b(web ?site|site|landing|page|homepage|portfolio|shop|store|blog|webseite|seite|web|strona|stron\S*)\b|web\s?str[aá]nk|str[aá]nk[uyaie]|webov)/i;
// said in so many words, it is a website whatever else is in the sentence
const SURE_WEB = /\b(web ?sites?|landing ?pages?|home ?page|web ?pages?|portfolio|webseite)\b|web\s?str[aá]nk|webov/i;
// next to a soft word ("page", "shop", "store") these mean a program: "a crm for my shop", "a page replacement simulator"
const PROGRAM = /\b(simulat\w*|compiler|kernel|engine|extension|plug-?in|mod|crm|erp|inventory|backtest\w*|firmware|emulator|algorithm|scraper|crawler)\b/i;
// a page that is a small tool, not a website for a business: the design rules of a business site don't fit it
const NOT_WEB = /\b(game|spiel|dashboard|calculator|rechner|cli|api|bot|script|counter|count(?:s|ing)?|cout|tally|tracker|timer|stopwatch|to-?do|quiz|converter)\b|\bplus\b.{0,15}\bminus\b/i;
// "no web", "not a website", "without a web page", "nie web", "keine webseite": the word is there, but it's what the user doesn't want
const NO = /(^|[^\p{L}])(?:no|not|non|without|instead of|rather than|(?:don'?t|do not) (?:want|need|make|build|create)|nie|ne|bez|žiadn\p{L}*|žádn\p{L}*|żadn\p{L}*|nechce\p{L}*|nechci|kein\p{L}*|nicht|ohne)(?:\s+(?:a|an|the|any|in|on|as|to|be|it|for|je|ein\p{L}*|im|auf))*[\s-]+(?:web(?!\s?(?:fonts?|search|sockets?|hooks?|workers?|storage))[\p{L}]*(?:[\s-](?:sites?|pages?|apps?|shops?|ui|based|str[aá]n\p{L}*))?|sites?|homepage|stron\p{L}*|str[aá]nk\p{L}*)(?!\p{L})/giu;
const wanted = (text) => String(text || '').replace(/’/g, "'").replace(NO, '$1 ');
/** A request for a website (not a game or a tool), where the look matters most. */
/**
 * What everyday words in a request mean in code, said plainly: a small model reads "should not forget" and keeps nothing.
 * Only what the request says; nothing when it says none of it.
 */
function meant(text) {
  const t = String(text || '').replace(/’/g, "'");
  const page = /\b(?:page|html|website|site|browser)\b|\.html?\b/i.test(t) && !/\b(?:node|python|cli|terminal|console)\b/i.test(t);
  const out = [];
  if (/\b(?:not|never|n't|doesn't|don't|shouldn't|shoud ?not|should ?not)\s+(?:\w+\s+){0,2}forget|\bremember(?:s|ed)?\s+(?:it|them|the|my|everything|after|when)|\bkeep(?:s)?\s+(?:\w+\s+){0,3}(?:after|when)\b[^.]{0,30}\b(?:clos|reload|refresh|restart|quit|exit)|\b(?:survives?|stays?|still there)\b[^.]{0,30}\b(?:clos|reload|refresh|restart)/i.test(t)) {
    out.push(page
      ? 'It must still have its data after the page is closed and opened again: save it in localStorage on every change, and read it from localStorage when the page loads.'
      : 'It must still have its data after the program ends and starts again: save it in a file (for example data.json) on every change, and read that file at the start.');
  }
  // "490, but free from 5000 on": small models often turn this round
  for (const m of t.matchAll(/(\d[\d.,]*)\s*([a-z€$£%]*)[^.;\n]{0,40}?\bfree (?:from|over|above|at|starting at)\s+(\d[\d.,]*)\s*([a-z€$£]*)(?:\s+on)?/gi)) {
    out.push(`"${m[0].trim()}" means: ${m[1]}${m[2] ? ` ${m[2]}` : ''} while the amount is below ${m[3]}${m[4] ? ` ${m[4]}` : ''}, and 0 when it is ${m[3]} or more.`);
  }
  if (/\b(?:without|no|zero)\s+(?:any\s+)?(?:packages|dependencies|libraries|npm)\b|\bplain node\b/i.test(t)) out.push('"without packages" means: only what the language has built in, like require(\'http\') in node, never express or any other package, and nothing to install.');
  // a plain node web api: small models write express habits (req.body, req.params) that plain node never fills
  if (/\b(?:without|no|zero)\s+(?:any\s+)?(?:packages|dependencies|libraries|npm|frameworks?)\b|\bplain node\b|\bnode:http\b|require\(['"]http['"]\)/i.test(t) && /\b(?:POST|PUT|PATCH|DELETE)\s+\//.test(t)) {
    out.push("A web api in plain node has no req.body and no req.params. Compare req.method and req.url. Read a JSON body like this: let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => { let data; try { data = JSON.parse(raw || '{}'); } catch { res.writeHead(400); return res.end('{\"error\":\"bad json\"}'); } /* use data here */ }); An id in the address, like /notes/5: const id = Number(req.url.split('/')[2]).");
  }
  if (/\b(?:never (?:lose|loses|loose)|unbeatable|can'?t be beaten|perfect (?:player|play|ai|computer)|best move)\b/i.test(t)) out.push('A player that never loses tries every free field with minimax: score a finished board from the side of the player who moves now (+10 minus the depth for a win, depth minus 10 for a loss, 0 for a draw), take the highest score on that player\'s turns and the lowest on the other player\'s turns, and pick the field with the highest score. A winning field is taken at once, and a field that stops the other player\'s win comes next.');
  if (page && /\b(?:phone|mobile|handy|iphone|android|smartphone)\b/i.test(t)) out.push('It must work on a phone: <meta name="viewport" content="width=device-width, initial-scale=1"> in the head, big buttons, nothing wider than the screen.');
  if (page && /\bno (?:react|vue|framework|packages?|libraries)\b|\b(?:plain|vanilla|pure)\s+(?:html|js|javascript)\b/i.test(t)) out.push('Plain HTML, CSS and JavaScript only: no framework, no package, no build step.');
  return out;
}

function isWebsite(text) { const t = wanted(text); return WEB.test(t) && !NOT_WEB.test(t) && (SURE_WEB.test(t) || !PROGRAM.test(t)); }
/** The user says in so many words that it must not be a website. */
function noWebsite(text) { const t = String(text || '').replace(/’/g, "'"); return wanted(t) !== t && !WEB.test(wanted(t)); }

/** Steps from a numbered (or bulleted) list in the model's reply: [{ text, check }], check being its "done when". */
function parseSteps(text) {
  const steps = [];
  const tests = new Set();
  const clean = String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  for (const line of clean.split('\n')) {
    const alone = steps.length && line.match(/^\s*(?:[-*•]\s+)?\**done when:?\**:?\s*(.+?)\s*$/i);
    if (alone) { steps[steps.length - 1].check = alone[1].slice(0, 240); continue; }
    const m = line.match(/^\s*(?:\d+[.):]|[-*•]|step\s*\d+[.:)]?)\s+(.+?)\s*$/i);
    if (!m) continue;
    const whole = m[1].replace(/\*\*|`/g, '').replace(/^step\s*\d+\s*[:.-]\s*/i, '').trim();
    const [, s, check] = whole.match(/^(.*?)\s*[|(,;–—-]*\s*done when:?\s*(.+?)\)?$/i) || ['', whole, ''];
    const max = check ? 240 : 140;
    if (/^(?:create|make|set up)\s+(?:an?\s+)?(?:new\s+)?(?:project\s+)?(?:directory|folder)\b(?!.*\band\b)/i.test(s)) continue; // the folder is there already
    if (/^(?:test|run|try|play)\s+(?:the|your|it)\b(?!.*\.\w)/i.test(s)) { tests.add(steps.length); } // Glazecode does that itself, unless it says what has to be true
    if (s.length > 2 && !/\?\s*$/.test(s)) steps.push({ text: s.length > max ? s.slice(0, max - 3) + '…' : s, check: check.slice(0, 240) });
  }
  // the same "done when" means the same step, written down more than once
  const out = [];
  steps.forEach((s, i) => {
    if (tests.has(i) && !s.check) return;
    const twin = s.check && out.find((o) => o.check === s.check);
    if (!twin) { out.push(s); return; }
    if (!twin.text.includes(s.text) && twin.text.length + s.text.length < 300) twin.text += `; ${s.text}`;
  });
  return out.slice(0, 8);
}
const parsePlan = (text) => parseSteps(text).map((s) => s.text);

/** The instruction sent to the model for step i (0-based). */
function stepPrompt(goal, steps, i, check = '', small = false) {
  const list = steps.map((s, k) => `${k + 1}. ${s}${k < i ? '  (done)' : k === i ? '  <- now' : ''}`).join('\n');
  return `We are building this step by step: "${goal}"

Plan:
${list}

Do ONLY step ${i + 1} of ${steps.length} now: ${steps[i]}${check ? `\nIt is done when: ${check}. Make sure that is really true before you finish.` : ''}
Earlier steps are done and their files are on disk (see the project files in the system message). Keep everything that already works.
Reply with one short sentence, then every new file complete in a code block labelled with its path, and every change to an existing file ${small ? 'the way the rules say' : 'as an edit block'}.${i === steps.length - 1 ? ' This is the last step: make sure the whole project works.' : ''}`;
}

function stepLabel(steps, i) {
  return `Step ${i + 1}/${steps.length} · ${steps[i]}`;
}

module.exports = { meant, oneFile, vague, understand, parseAsk, precise, splitBrief, needsPlan, PLANNER_PROMPT, PLANNER_EXISTING, parseSteps, isWebsite, noWebsite, parsePlan, stepPrompt, stepLabel };
