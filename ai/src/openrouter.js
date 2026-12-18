// "Best free AI" on OpenRouter: Glazecode picks the best free model itself and moves on to the next one when
// a model is busy or gone, so nobody has to choose, switch or pay.
//
// Only models that cost nothing are ever used: the id ends in ":free" and every price OpenRouter lists for it is 0.
// Each request also carries a price limit of 0, so OpenRouter refuses it if a model stopped being free in the meantime.
// No network code here: providers.js does the requests, this file only decides.
'use strict';

const AUTO = 'best-free-auto';
const BASE = 'https://openrouter.ai/api/v1';
const PRIVACY_URL = 'https://openrouter.ai/settings/privacy';

const FRESH_MS = 60 * 60 * 1000; // free models come and go: look again every hour
const REST_MS = 5 * 60 * 1000; // how long a model that failed is left alone
const GONE_MS = 60 * 60 * 1000;
const MAX_TRIES = 5; // every try counts towards OpenRouter's daily limit for free models
const THINKING = 8000; // most free models think first, and that comes out of the same token limit
const MIN_CONTEXT = 32000;

let models = [];
let learned = 0;
const resting = new Map(); // model id -> time it may be used again

const clean = (u) => String(u || '').trim().replace(/\/+$/, '');
const is = (baseUrl) => clean(baseUrl) === (process.env.GLAZECODE_TEST_OPENROUTER || BASE);
const isAuto = (baseUrl, model) => model === AUTO && is(baseUrl);

/** Costs nothing at all: not per token, not per request, not per picture. */
function isFree(m) {
  const prices = Object.values((m && m.pricing) || {});
  return /:free$/.test((m && m.id) || '') && prices.length > 0 && prices.every((p) => p !== '' && p !== null && Number(p) === 0);
}

/** The biggest size in a model's name, in billions: "gemma-4-26b-a4b" is 26. 0 when the name doesn't say. */
const sizeOf = (id) => Math.max(0, ...[...String(id).matchAll(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b(?![a-z0-9])/gi)].map((m) => Number(m[1])));

/** Can it write code in a chat? Leaves out other names for the same model (~), pictures and music, safety filters and tiny models. */
function suits(m, now) {
  const out = (m.architecture && m.architecture.output_modalities) || ['text'];
  const size = sizeOf(m.id);
  return !m.id.startsWith('~') && out.length === 1 && out[0] === 'text' && (m.context_length || 0) >= MIN_CONTEXT
    && !/guard|safety|moderation|toolcall/i.test(m.id) && !(size && size <= 4)
    && !(m.expiration_date && Date.parse(m.expiration_date) <= now);
}

/** How good a model is, from the test results OpenRouter publishes. -1 when nobody tested it. */
function score(m) {
  const aa = (m.benchmarks && m.benchmarks.artificial_analysis) || {};
  return typeof aa.intelligence_index === 'number' ? aa.intelligence_index : -1;
}
function codeElo(m) {
  const r = ((m.benchmarks && m.benchmarks.design_arena) || []).find((x) => x.category === 'codecategories');
  return (r && r.elo) || 0;
}

/** The free models worth using, best first. Untested ones come last, newest first. */
function rank(list, now = Date.now()) {
  return list.filter((m) => isFree(m) && suits(m, now))
    .sort((a, b) => score(b) - score(a) || codeElo(b) - codeElo(a) || (b.created || 0) - (a.created || 0));
}

/** Takes in the answer of GET /models. */
function learn(list, now = Date.now()) {
  if (!Array.isArray(list) || !list.length) return;
  models = rank(list, now);
  learned = now;
}

const stale = (now = Date.now()) => now - learned > FRESH_MS;
const names = () => models.map((m) => m.id);

/** The models to try for one request: the best ones that work right now, or the two that rest the shortest when none do. */
function candidates(now = Date.now(), pictures = false) {
  const until = (m) => resting.get(m.id) || 0;
  const ready = models.filter((m) => until(m) <= now);
  if (pictures) ready.sort((a, b) => sees(b) - sees(a)); // still the best first among those that can see
  return ready.length ? ready.slice(0, MAX_TRIES) : models.slice().sort((a, b) => until(a) - until(b)).slice(0, 2);
}

/** Can it look at pictures? */
const sees = (m) => ((m.architecture && m.architecture.input_modalities) || []).includes('image');
/** What best-free-auto can take: as much text as the smallest of the models it tries first. */
function size() {
  const first = candidates();
  return first.length ? { window: Math.min(...first.map((m) => m.context_length)), sees: models.some(sees) } : {};
}

/** Leave a model alone for a while after it failed. */
function rest(id, e, now = Date.now()) {
  const ms = e && e.retryAfter ? Math.min(e.retryAfter * 1000, GONE_MS) : e && e.status === 404 ? GONE_MS : REST_MS;
  resting.set(id, now + ms);
}

/** What goes into the request besides the messages: room for thinking, and nothing that costs money. */
function extras(m, maxTokens) {
  const most = (m.top_provider && m.top_provider.max_completion_tokens) || Infinity;
  return { max_tokens: Math.min(maxTokens + THINKING, most), provider: { max_price: { prompt: 0, completion: 0, request: 0 } } };
}

const stop = (message, status, retryable = false) => Object.assign(new Error(message), { status, retryable, plan: true });

/**
 * An error another model can't help with, in plain words, or null when the next model should be tried.
 * OpenRouter's own limits count for all free models together; only those carry X-RateLimit headers.
 */
function final(e, now = Date.now()) {
  if (e.status === 401) return e;
  if (e.status === 402) return stop('OpenRouter says this account or key has no credit left to use. Free models need a balance that is not below zero: check it on openrouter.ai/credits. Nothing was charged.', 402);
  if (e.status !== 429 || !e.limitReset) return null;
  if (e.limitReset - now < 2 * 60 * 1000) return Object.assign(new Error('OpenRouter allows 20 free requests a minute, and they are used up for this minute.'), { status: 429, retryable: true });
  const at = new Date(e.limitReset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return stop(`Today's free requests on OpenRouter are used up. They count for all free models together, so switching doesn't help. You get new ones at ${at}. Nothing was charged. Until then you can use a model on this PC.`, 429);
}

/** Every model failed: say why. */
function allFailed(last) {
  if (last && /data policy|privacy/i.test(last.message)) {
    return stop(`OpenRouter's privacy settings for your account block the free models. Allow free models there, then try again: ${PRIVACY_URL}`, last.status);
  }
  const err = new Error(`None of the free models on OpenRouter could answer right now.${last ? `\n${last.message}` : ''}`);
  return Object.assign(err, { retryable: true }); // no status: a 403 from one model doesn't mean the key is wrong
}

const reset = () => { models = []; learned = 0; resting.clear(); };

module.exports = { AUTO, BASE, is, isAuto, isFree, rank, learn, stale, names, candidates, size, rest, extras, final, allFailed, reset };
