// What a model can take: how much text it reads at once, and whether it can see pictures.
// Servers say it in their model list (learned in providers.js) or, for Ollama, on /api/show. Where nobody says
// anything, a short list of well-known names helps, and otherwise the number from the settings counts.
'use strict';
const vscode = require('vscode');

const known = new Map(); // "server model" -> { window: tokens, sees: true | false }
const shrunk = new Map(); // "server model" -> share of the project text that still fits, after the server said "too long"
const id = (baseUrl, model) => `${String(baseUrl || '').replace(/\/+$/, '')} ${model}`;

const CHARS = 3.2; // characters per token in code, on the careful side
const MOST = 120000; // more text than this makes answers slow and, on paid servers, expensive
const LEAST = 6000;

// [name, tokens it reads, sees pictures]; only used when the server says nothing
const NAMES = [
  [/claude/i, 200000, true],
  [/gemini/i, 1000000, true],
  [/gpt-?5|gpt-4\.1|gpt-4o|\bo[34]\b/i, 128000, true],
  [/grok-4/i, 128000, true],
  [/deepseek/i, 64000, false],
  [/codestral|mistral-large|devstral/i, 128000, false],
  [/llava|moondream|minicpm-v|qwen[\d.]*-?vl|pixtral|llama-?3\.2-vision|gemma-?3(?!n)/i, 0, true],
  [/qwen[\d.]*-?coder|codellama|starcoder/i, 0, false],
];

function set(baseUrl, model, what) { known.set(id(baseUrl, model), { ...known.get(id(baseUrl, model)), ...what }); }

/** Takes in one entry of a server's model list. */
function learn(baseUrl, m) {
  const name = m && (m.id || m.name);
  if (!name) return;
  const top = m.top_provider || {};
  const window = Number(top.context_length || m.context_length || m.context_window || m.max_model_len || m.max_context_length || m.max_input_tokens || (m.meta && m.meta.n_ctx)) || 0;
  const inputs = (m.architecture && m.architecture.input_modalities) || m.supported_input_modalities;
  const sees = Array.isArray(inputs) ? inputs.includes('image') : m.capabilities && typeof m.capabilities.vision === 'boolean' ? m.capabilities.vision : undefined;
  const params = Number(m.meta && m.meta.n_params) / 1e9 || 0;
  if (params) set(baseUrl, name, { size: params });
  if (window || sees !== undefined) set(baseUrl, name, { ...(window ? { window } : {}), ...(sees !== undefined ? { sees } : {}) });
}

/** What Ollama's /api/show says. The window a model really runs with is num_ctx, not the most it could do. */
function fromOllama(baseUrl, model, j) {
  const n = String((j && j.parameters) || '').match(/^\s*num_ctx\s+(\d+)/m);
  const caps = j && j.capabilities;
  const size = parseFloat(String((j && j.details && j.details.parameter_size) || '').match(/^[\d.]+(?=B)/i)) || 0;
  set(baseUrl, model, { asked: true, ...(size ? { size } : {}), ...(n ? { window: Number(n[1]) } : {}), ...(Array.isArray(caps) ? { sees: caps.includes('vision') } : {}) });
}

function of(baseUrl, model) {
  const k = known.get(id(baseUrl, model)) || {};
  const named = NAMES.find(([re]) => re.test(model || '')) || [];
  const tuned = String(model || '').match(/:(\d+)k$/); // Glazecode's own copies are named after their window (localai.js)
  return {
    window: k.window || (tuned ? Number(tuned[1]) * 1024 : 0) || named[1] || 0,
    sees: k.sees !== undefined ? k.sees : named[2],
    asked: !!k.asked,
  };
}

const SMALL = 8; // billion parameters
/**
 * A small model (most that run on a normal PC). Measured on such models: they copy a whole short file far more reliably than
 * they write an exact change to it, and splitting a clear request into steps makes their work worse, not better.
 */
function small(baseUrl, model) {
  if (baseUrl === undefined) { baseUrl = config().get('baseUrl', ''); model = config().get('chatModel', ''); }
  const k = known.get(id(baseUrl, model)) || {};
  const named = [...String(model || '').matchAll(/(?<![a-z\d.])e?(\d+(?:\.\d+)?)b(?![a-z\d])/gi)].map((m) => Number(m[1]));
  const size = k.size || (named.length ? Math.max(...named) : 0);
  return size > 0 && size <= SMALL;
}

const config = () => vscode.workspace.getConfiguration('glazecode');

/** How many characters of the project go along with a request: what fits this model, or the number from the settings. */
function room(baseUrl, model) {
  const c = config();
  if (baseUrl === undefined) { baseUrl = c.get('baseUrl', ''); model = c.get('chatModel', ''); }
  let n = Number(c.get('maxContextChars', 24000)) || 24000;
  const { window } = of(baseUrl, model);
  if (window && c.get('fitContext', true)) {
    // the answer, the rules and the conversation need their share too
    const free = (window - Math.min(c.get('maxTokens', 4096), window / 3) - Math.min(3000, window / 5)) * CHARS;
    n = Math.min(MOST, Math.max(LEAST, Math.round(free * 0.75)));
  }
  const share = shrunk.get(id(baseUrl, model));
  return share ? Math.max(LEAST, Math.round(n * share)) : n;
}

/** The server said the request was too long: send half as much from now on. False when there is nothing left to cut. */
function shrink(baseUrl, model) {
  const k = id(baseUrl, model);
  if (room(baseUrl, model) <= LEAST) return false;
  shrunk.set(k, (shrunk.get(k) || 1) / 2);
  return true;
}

const TOO_LONG = /context (?:length|window|size)|maximum context|too many (?:input )?tokens|prompt (?:is )?too long|exceeds? (?:the )?(?:available |model'?s? )?(?:context|max\w* (?:input|prompt))|input (?:is )?too long|reduce the length|request (?:body )?too large|max size: \d+ tokens/i;
const NO_PICTURES = /image|vision|multi-?modal|picture/i;
const tooLong = (e) => !!e && (e.status === 413 || ((!e.status || [400, 422, 500].includes(e.status)) && TOO_LONG.test(e.message || '')));
/** The model (or its server) doesn't take pictures. */
const blind = (e) => !!e && [400, 404, 415, 422, 500, 501].includes(e.status) && NO_PICTURES.test(e.message || '');

/**
 * What to expect from this model, said plainly, for the settings: [line]. Only what is known; nothing when nothing is.
 * The small-model line is what the scoreboard (build/score.js) shows on such models, not a guess.
 */
function honest(baseUrl, model) {
  if (!model) return [];
  const out = [];
  const { window, sees } = of(baseUrl, model);
  if (small(baseUrl, model)) out.push('A small model: good for small programs, single files and simple fixes. Whole apps and changes across many files often go wrong or take many tries. A bigger model does much better there.');
  if (/(^|\/)openrouter\/free|free-auto|:free$/i.test(model)) out.push('Free models: which one answers can change, and there is a daily limit, so the quality of answers can differ from day to day.');
  if (window && window < 16000) out.push(`It reads only about ${Math.round(window * CHARS / 1000)} thousand characters at once, so in a big project it sees only the parts that matter most.`);
  if (sees === false) out.push('It can\'t look at pictures, so screenshots of your pages are left out.');
  return out;
}

module.exports = { honest, small, learn, set, of, fromOllama, room, shrink, tooLong, blind, forget: () => { known.clear(); shrunk.clear(); } };
