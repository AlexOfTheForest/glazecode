// Talks to the user's own model server. Two wire formats cover almost everything:
//  - "openai":    POST {baseUrl}/chat/completions  (Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, ...)
//  - "anthropic": POST {baseUrl}/messages
//  - "chatgpt":   POST api.openai.com/v1/responses, paid for by the user's ChatGPT plan (see chatgpt.js)
//  - "copilot":   GitHub's Copilot runtime, paid for by the user's Copilot plan (see copilot.js)
// No SDKs, no dependencies: plain fetch, so it's easy to audit.
const vscode = require('vscode');
const log = require('./log');
const chatgpt = require('./chatgpt');
const copilot = require('./copilot');
const openrouter = require('./openrouter');
const modelinfo = require('./modelinfo');

let secrets;
function init(context) { secrets = context.secrets; chatgpt.init(context); copilot.init(context); }

class NotConfiguredError extends Error {
  constructor() { super('No AI model is connected yet. Run "Glazecode: Connect AI Model…".'); this.name = 'NotConfiguredError'; }
}

function config() {
  const c = vscode.workspace.getConfiguration('glazecode');
  const chatModel = c.get('chatModel', '');
  return {
    apiType: c.get('apiType', 'openai'),
    baseUrl: String(c.get('baseUrl', '') || '').trim().replace(/\/+$/, ''),
    chatModel,
    autocompleteModel: c.get('autocomplete.model', '') || chatModel,
    temperature: c.get('temperature', 0.2),
    maxTokens: c.get('maxTokens', 4096),
    extraHeaders: c.get('extraHeaders', {}) || {},
  };
}

const keyName = (baseUrl) => `glazecode.apiKey:${baseUrl}`;
async function getApiKey(baseUrl) { return (await secrets.get(keyName(baseUrl))) || ''; }
async function storeApiKey(baseUrl, key) {
  if (key) await secrets.store(keyName(baseUrl), key);
  else await secrets.delete(keyName(baseUrl));
}

async function buildHeaders(apiType, baseUrl, extraHeaders = {}, key) {
  if (apiType === 'chatgpt') return { 'Content-Type': 'application/json', Authorization: `Bearer ${await chatgpt.token()}` };
  if (key === undefined) key = await getApiKey(baseUrl);
  const h = { 'Content-Type': 'application/json' };
  if (apiType === 'anthropic') {
    h['anthropic-version'] = '2023-06-01';
    if (key) h['x-api-key'] = key;
  } else if (key) {
    h['Authorization'] = `Bearer ${key}`;
  }
  return { ...h, ...extraHeaders };
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 529, 530]);

async function httpError(res, url) {
  const text = await res.text().catch(() => '');
  const host = (() => { try { return new URL(url).host; } catch { return url; } })();
  let detail = text.slice(0, 800);
  if (/^\s*(<!DOCTYPE|<html)/i.test(text)) {
    // An HTML error page (e.g. from Cloudflare or nginx in front of the model server): keep only its title.
    const title = ((text.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim();
    const via = /cloudflare|cf-wrapper|cf-error/i.test(text) ? 'Cloudflare' : 'the proxy';
    detail = `${via} says: "${title || 'error page'}"`;
    if (res.status >= 500) detail += `. The model server behind ${host} isn't responding: check that it is running.`;
  }
  const err = new Error(`HTTP ${res.status} ${res.statusText} from ${url}${detail ? `\n${detail}` : ''}`);
  err.status = res.status;
  err.retryable = RETRYABLE.has(res.status);
  err.retryAfter = Number(res.headers.get('retry-after')) || 0;
  err.limitReset = Number(res.headers.get('x-ratelimit-reset')) || 0;
  return err;
}

function friendly(e, url) {
  if (e.name === 'AbortError') return e;
  if (e.status) return e;
  const cause = e.cause && (e.cause.code || e.cause.message);
  const err = new Error(`Could not reach ${url}${cause ? ` (${cause})` : ''}. Is your model server running?`);
  err.cause = e;
  err.unreachable = true;
  err.retryable = true;
  return err;
}

/** Parse a Server-Sent-Events body into the payload of each `data:` line. */
async function* sseData(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  if (buf.startsWith('data:')) yield buf.slice(5).trim();
}

const openaiDelta = (j) => j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
const reasoningDelta = (j) => {
  const d = j.choices && j.choices[0] && j.choices[0].delta;
  if (d) return d.reasoning_content || d.reasoning || '';
  return (j.type === 'content_block_delta' && j.delta && j.delta.thinking) || '';
};
const anthropicDelta = (j) => (j.type === 'content_block_delta' && j.delta && j.delta.text) || '';
const responsesDelta = (j) => (j.type === 'response.output_text.delta' && j.delta) || '';

// ---------- pictures ----------
/** A message's pictures ("data:image/png;base64,…") in the form each kind of server wants. Messages without any stay plain text. */
function wire(apiType, messages) {
  return messages.map(({ role, content, images }) => {
    const pics = (images || []).map((url) => ({ url, m: /^data:(image\/[\w.+-]+);base64,([\s\S]+)$/.exec(url) })).filter((p) => p.m);
    if (!pics.length) return { role, content };
    if (apiType === 'anthropic') return { role, content: [...pics.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.m[1], data: p.m[2] } })), { type: 'text', text: content }] };
    if (apiType === 'chatgpt') return { role, content: [{ type: 'input_text', text: content }, ...pics.map((p) => ({ type: 'input_image', image_url: p.url }))] };
    return { role, content: [{ type: 'text', text: content }, ...pics.map((p) => ({ type: 'image_url', image_url: { url: p.url } }))] };
  });
}
const hasPictures = (messages) => messages.some((m) => m.images && m.images.length);
/** For a model that can't see: the pictures go, and it is told so instead of guessing what was on them. */
const withoutPictures = (messages) => messages.map(({ images, ...m }) => (images && images.length ? { ...m, content: `${m.content}\n\n(${images.length === 1 ? 'A picture was' : `${images.length} pictures were`} attached here that you can't see. Say so if you need to know what is on it.)` } : m));
/** The traffic log shows how big a picture was instead of a wall of letters. */
const forLog = (body, pictures) => (pictures ? JSON.parse(JSON.stringify(body, (k, v) => (typeof v === 'string' && v.length > 500 && (k === 'data' || v.startsWith('data:image/')) ? `(picture, ${Math.round(v.length * 0.75 / 1024)} KB)` : v))) : body);

const lookedUp = new Map(); // "server model" -> the one time its size was asked for
/** Learns how much text the model reads at once and whether it sees pictures, from its own server. Never fails, and asks once. */
function learnAbout(server, name) {
  const c = server || config();
  const baseUrl = String(c.baseUrl || '').replace(/\/+$/, '');
  const model = name || config().chatModel;
  if (c.apiType === 'copilot') { modelinfo.set(baseUrl, model, { sees: false }); return Promise.resolve(); }
  if (!baseUrl || !model || c.apiType === 'chatgpt' || openrouter.isAuto(baseUrl, model)) return Promise.resolve();
  const key = `${baseUrl} ${model}`;
  if (!lookedUp.has(key)) {
    const ask = async () => {
      if (/:11434\/v1$/.test(baseUrl)) return ollamaShow(baseUrl, model);
      return listModels(c.apiType, baseUrl, undefined, c.extraHeaders || {});
    };
    lookedUp.set(key, Promise.race([ask().catch(() => {}), new Promise((r) => { const t = setTimeout(r, 4000); if (t.unref) t.unref(); })]));
  }
  return lookedUp.get(key);
}

/** Ollama says more about a model on its own address than on the OpenAI-style one. */
async function ollamaShow(baseUrl, model) {
  const url = baseUrl.replace(/\/v1$/, '/api/show');
  const headers = { 'Content-Type': 'application/json' };
  const body = { model };
  const entry = log.start({ purpose: 'model size', url, headers, body });
  try {
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw await httpError(res, url);
    modelinfo.fromOllama(baseUrl, model, await res.json());
    log.finish(entry, { status: res.status });
  } catch (e) { log.finish(entry, { error: e.message }); }
}

const THINK_FIRST = '\n\nThink before you answer: inside <think> and </think>, work out what is really being asked, what could go wrong, and check your solution against the code you were shown. Then give the answer.';

/**
 * Stream a chat completion. Yields text chunks.
 * @param {{system?: string, messages: {role: string, content: string, images?: string[]}[], model?: string, purpose: string,
 *          signal?: AbortSignal, maxTokens?: number, temperature?: number, stop?: string[], onRequest?: (entry) => void,
 *          server?: {apiType: string, baseUrl: string, extraHeaders?: object}}} opts
 * `server` sends this one request to another connected server (Team mode); the key is looked up for that address.
 * `deep` asks the model to think longer first. `onBlind` hears about a model that can't see the pictures in a message.
 */
async function* streamChat(opts) {
  const c = opts.server ? { ...config(), extraHeaders: {}, ...opts.server, baseUrl: String(opts.server.baseUrl).replace(/\/+$/, '') } : config();
  const model = opts.model || c.chatModel;
  if (!c.baseUrl || !model) throw new NotConfiguredError();
  let pictures = hasPictures(opts.messages);
  if (pictures && !openrouter.isAuto(c.baseUrl, model) && (c.apiType === 'copilot' || modelinfo.of(c.baseUrl, model).sees === false)) {
    if (opts.onBlind) opts.onBlind(model);
    opts = { ...opts, messages: withoutPictures(opts.messages) };
    pictures = false;
  }
  // servers that take a thinking level get one; every other model is asked in words
  const level = opts.deep && (c.apiType === 'chatgpt' || openrouter.is(c.baseUrl));
  if (opts.deep && !level && !opts.toldToThink) opts = { ...opts, toldToThink: true, system: `${opts.system || ''}${THINK_FIRST}` };
  if (c.apiType === 'copilot') { yield* copilotChat(opts, model); return; }
  if (openrouter.isAuto(c.baseUrl, model)) { yield* freeChat(opts, c); return; }
  const temperature = opts.temperature ?? c.temperature;
  const maxTokens = opts.maxTokens || c.maxTokens;

  let url, body, extract;
  if (c.apiType === 'chatgpt') {
    url = `${chatgpt.API}/responses`;
    body = chatgpt.responsesBody({ model, system: opts.system, messages: wire(c.apiType, opts.messages) });
    if (level) body.reasoning = { effort: 'high' };
    extract = responsesDelta;
  } else if (c.apiType === 'anthropic') {
    url = `${c.baseUrl}/messages`;
    body = { model, max_tokens: maxTokens, temperature, stream: true, messages: wire(c.apiType, opts.messages) };
    if (opts.system) body.system = opts.system;
    if (opts.stop) body.stop_sequences = opts.stop;
    extract = anthropicDelta;
  } else {
    url = `${c.baseUrl}/chat/completions`;
    const said = wire(c.apiType, opts.messages);
    const messages = opts.system ? [{ role: 'system', content: opts.system }, ...said] : said;
    body = { model, messages, stream: true, temperature, max_tokens: maxTokens };
    // the same request gives the same answer; a new try asks for another one on purpose
    if (opts.seed !== undefined) body.seed = opts.seed;
    if (opts.stop) body.stop = opts.stop;
    if (level) { body.reasoning = { effort: 'high' }; body.max_tokens += 8000; }
    if (opts.extras) Object.assign(body, opts.extras);
    extract = openaiDelta;
  }

  const headers = await buildHeaders(c.apiType, c.baseUrl, c.extraHeaders);
  const entry = log.start({ purpose: opts.purpose, url, headers, body: forLog(body, pictures) });
  if (opts.onRequest) opts.onRequest(entry);

  let text = '';
  let finish = null;
  let thinking = false;
  const [OPEN, CLOSE] = opts.think || ['<think>', '</think>\n'];
  let outcome = { error: 'stopped by user' };
  let again = false;
  try {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: opts.signal });
    } catch (e) { throw friendly(e, url); }
    if (!res.ok) throw c.apiType === 'chatgpt' ? await chatgpt.explain(res) : await httpError(res, url);
    let completed = c.apiType !== 'chatgpt';
    for await (const data of sseData(res.body)) {
      if (data === '[DONE]') break;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (c.apiType === 'chatgpt') {
        // The Responses API names its events; only response.completed means the answer is whole.
        if (j.type === 'error' || j.type === 'response.failed') throw chatgpt.errorFrom(0, j.type === 'error' ? j : (j.response || {}));
        if (j.type === 'response.completed') { completed = true; finish = 'stop'; }
        if (j.type === 'response.incomplete') { completed = true; finish = 'length'; }
        if (j.type === 'response.reasoning_summary_text.delta' && !text) { if (!thinking) { thinking = true; yield OPEN; } yield j.delta || ''; }
      }
      if (j.error) throw Object.assign(new Error(typeof j.error === 'string' ? j.error : (j.error.message || JSON.stringify(j.error))), { code: j.error.code });
      const fr = (j.choices && j.choices[0] && j.choices[0].finish_reason) || (j.type === 'message_delta' && j.delta && j.delta.stop_reason);
      if (fr) finish = fr === 'max_tokens' ? 'length' : fr;
      const r = reasoningDelta(j);
      if (r && !text) { if (!thinking) { thinking = true; yield OPEN; } yield r; }
      const d = extract(j);
      if (d) { if (thinking) { thinking = false; yield CLOSE; } text += d; yield d; }
    }
    if (!completed) throw Object.assign(new Error('The connection to ChatGPT ended before the answer was complete.'), { retryable: true });
    outcome = { status: res.status };
    if (opts.onFinish) opts.onFinish(finish);
  } catch (e) {
    outcome = { error: e.name === 'AbortError' ? 'cancelled' : e.message };
    // the server says this model takes no pictures: remember it, and ask once more without them
    if (!pictures || text || !modelinfo.blind(e)) throw e;
    modelinfo.set(c.baseUrl, model, { sees: false });
    again = true;
  } finally {
    log.finish(entry, { response: text, ...outcome });
  }
  if (again) yield* streamChat(opts);
}

const FIRST_WORD_MS = 60 * 1000; // a free model that says nothing for this long is too busy
const THINK = ['\0think', '\0answer']; // marks no model can write itself
const answerOf = (t) => t.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();

/**
 * "Best free AI" on OpenRouter: the best free model answers, and when it can't, the next one does.
 * Once part of the answer is out it can't start over with another model: then the error goes to the caller,
 * which continues the answer, and that request picks a model that works.
 */
async function* freeChat(opts, c) {
  if (openrouter.stale()) {
    try { await listModels(c.apiType, c.baseUrl, undefined, c.extraHeaders); } catch (e) { if (!openrouter.names().length) throw e; }
  }
  let last = null;
  // however many models think before one answers, the caller gets a single <think> block at the start
  let thought = '';
  for (const m of openrouter.candidates(Date.now(), hasPictures(opts.messages))) {
    let out = '';
    let thinking = false;
    let finish = null;
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(new Error(`${m.id} did not answer within ${FIRST_WORD_MS / 1000} seconds`)), FIRST_WORD_MS);
    if (opts.onModel) opts.onModel(m.id);
    try {
      for await (const d of streamChat({
        ...opts,
        model: m.id,
        think: THINK,
        extras: openrouter.extras(m, opts.maxTokens || c.maxTokens),
        signal: opts.signal ? AbortSignal.any([opts.signal, late.signal]) : late.signal,
        onFinish: (r) => { finish = r; },
      })) {
        clearTimeout(timer);
        if (d === THINK[0] || d === THINK[1]) {
          thinking = d === THINK[0];
          if (thinking && !thought) { thought = 'open'; yield '<think>'; }
          continue;
        }
        if (thinking) { if (thought === 'open') yield d; continue; }
        if (thought === 'open') { thought = 'closed'; yield '</think>\n'; }
        out += d;
        yield d;
      }
      if (answerOf(out)) { if (opts.onFinish) opts.onFinish(finish); return; }
      last = new Error(`${m.id} sent an empty answer`);
    } catch (e) {
      if (opts.signal && opts.signal.aborted) throw e;
      if (late.signal.aborted) last = late.signal.reason;
      else if (e.unreachable) throw e; // no internet: the other models can't be reached either
      else {
        if (!e.status && e.code) e.status = Number(e.code) || undefined;
        const end = openrouter.final(e);
        if (end) throw end;
        last = e;
      }
      if (answerOf(out)) { openrouter.rest(m.id, last); throw Object.assign(last, { status: undefined, retryable: true }); }
    } finally { clearTimeout(timer); }
    openrouter.rest(m.id, last);
  }
  throw openrouter.allFailed(last);
}

/** Copilot runs through GitHub's own runtime instead of HTTP; the log still shows what was asked and answered. */
async function* copilotChat(opts, model) {
  const entry = log.start({ purpose: opts.purpose, method: 'RPC', url: 'GitHub Copilot runtime (this PC) → api.githubcopilot.com', headers: {}, body: { model, system: opts.system, messages: opts.messages } });
  if (opts.onRequest) opts.onRequest(entry);
  let text = '';
  let outcome = { error: 'stopped by user' };
  try {
    for await (const d of copilot.stream({ model, system: opts.system, messages: opts.messages, signal: opts.signal, onFinish: opts.onFinish })) {
      text += d;
      yield d;
    }
    outcome = { status: 'ok' };
  } catch (e) {
    outcome = { error: e.name === 'AbortError' ? 'cancelled' : e.message };
    throw e;
  } finally {
    log.finish(entry, { response: text, ...outcome });
  }
}

/** Convenience: run streamChat to completion and return the full text. */
async function chat(opts) {
  let out = '';
  for await (const d of streamChat(opts)) out += d;
  return out;
}

/** Fill-in-the-middle completion via the OpenAI-style /completions endpoint (prompt + suffix). */
async function completeFim({ prompt, suffix, model, signal, maxTokens = 128, stop }) {
  const c = config();
  if (!c.baseUrl || !model) throw new NotConfiguredError();
  const url = `${c.baseUrl}/completions`;
  const body = { model, prompt, suffix, max_tokens: maxTokens, temperature: 0, stream: false };
  if (stop) body.stop = stop;
  const headers = await buildHeaders(c.apiType, c.baseUrl, c.extraHeaders);
  const entry = log.start({ purpose: 'autocomplete', url, headers, body });
  let text = '';
  try {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    } catch (e) { throw friendly(e, url); }
    if (!res.ok) throw await httpError(res, url);
    const j = await res.json();
    text = (j.choices && j.choices[0] && j.choices[0].text) || '';
    log.finish(entry, { response: text, status: res.status });
    return text;
  } catch (e) {
    log.finish(entry, { response: text, error: e.name === 'AbortError' ? 'cancelled' : e.message });
    throw e;
  }
}

/** List models offered by an endpoint (GET {baseUrl}/models). */
async function listModels(apiType, baseUrl, key, extraHeaders = config().extraHeaders) {
  if (apiType === 'chatgpt') return chatgpt.listModels();
  if (apiType === 'copilot') return (await copilot.listModels()).map((m) => m.id);
  baseUrl = baseUrl.replace(/\/+$/, '');
  // GitHub Models lists its models in a catalogue next to the inference address
  const url = baseUrl === 'https://models.github.ai/inference' ? 'https://models.github.ai/catalog/models' : `${baseUrl}/models`;
  const headers = await buildHeaders(apiType, baseUrl, extraHeaders, key);
  delete headers['Content-Type'];
  const entry = log.start({ purpose: 'list models', method: 'GET', url, headers });
  try {
    let res;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
    } catch (e) { throw friendly(e, url); }
    if (!res.ok) throw await httpError(res, url);
    const j = await res.json();
    const all = Array.isArray(j) ? j : j.data || j.models || [];
    for (const m of all) modelinfo.learn(baseUrl, m);
    const ids = all.map((m) => m.id || m.name).filter(Boolean).sort();
    if (openrouter.is(baseUrl)) { openrouter.learn(j.data); modelinfo.set(baseUrl, openrouter.AUTO, openrouter.size()); ids.unshift(openrouter.AUTO); }
    log.finish(entry, { response: ids.join('\n'), status: res.status });
    return ids;
  } catch (e) {
    log.finish(entry, { error: e.message });
    throw e;
  }
}

/** OpenRouter lists its models without looking at the key, so the key is checked here. Returns how many free requests a day it gets. */
async function checkOpenRouterKey(baseUrl, key) {
  const url = `${baseUrl.replace(/\/+$/, '')}/key`;
  const headers = { Authorization: `Bearer ${key}` };
  const entry = log.start({ purpose: 'check key', method: 'GET', url, headers });
  try {
    let res;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
    } catch (e) { throw friendly(e, url); }
    if (!res.ok) throw await httpError(res, url);
    const { data } = await res.json();
    log.finish(entry, { response: 'the key works', status: res.status });
    return ((data && data.free_model_daily_requests) || {}).limit || 0;
  } catch (e) {
    log.finish(entry, { error: e.message });
    throw e;
  }
}

/** Remove reasoning blocks and markdown fences from code-only answers. */
function cleanCode(text) {
  let t = text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  const fence = t.match(/```[^\n`]*\n([\s\S]*?)(\n```|$)/);
  if (fence && t.trim().startsWith('```')) t = fence[1];
  return t;
}

/** True when an API key would travel unencrypted over a network that isn't this PC or a private LAN. */
function isPlainHttpRemote(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:') return false;
    const h = u.hostname;
    return !(h === 'localhost' || h === '::1' || h === '[::1]' || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /\.(local|lan|home\.arpa|internal)$/.test(h));
  } catch { return false; }
}

const isAuthError = (e) => e && (e.status === 401 || e.status === 403);

module.exports = { learnAbout, wire, isPlainHttpRemote, isAuthError, init, config, getApiKey, storeApiKey, streamChat, chat, completeFim, listModels, checkOpenRouterKey, cleanCode, NotConfiguredError };
