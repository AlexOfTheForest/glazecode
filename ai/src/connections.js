// Every model server you have connected, so the chat can switch between them.
// Server addresses and model names live in globalState; API keys and extra headers
// stay in the OS secret store, one entry per server address.
const vscode = require('vscode');
const providers = require('./providers');
const localai = require('./localai');
const chatgpt = require('./chatgpt');
const copilot = require('./copilot');
const openrouter = require('./openrouter');
const ICONS = require('./brandicons');

const KEY = 'glazecode.connections';
let secrets;
let switching = false; // settings change one key at a time; ignore the half-switched state
function init(context) { secrets = context.secrets; }

const clean = (u) => String(u || '').trim().replace(/\/+$/, '');
const headersKey = (baseUrl) => `glazecode.headers:${clean(baseUrl)}`;

/** Which known provider a server address belongs to ('local', a cloud id, or 'custom'). */
function providerOf(baseUrl) {
  const b = clean(baseUrl);
  const p = localai.CLOUD.find((x) => clean(x.baseUrl) === b);
  if (p) return p;
  if (b === chatgpt.ID) return { id: 'chatgpt', name: 'ChatGPT plan', color: '#10a37f', icon: ICONS.openai };
  if (b === copilot.ID) return { id: 'copilot', name: 'GitHub Copilot', color: '#24292f', icon: ICONS.github };
  if (b.startsWith(clean(localai.OLLAMA))) return { id: 'local', name: 'This PC (Ollama)', color: '#a9c47f' };
  let host = b;
  try { host = new URL(b).host; } catch { /* keep raw */ }
  return { id: 'custom', name: host || 'My server', color: '#a585f2' };
}

function list(state) {
  const all = state.get(KEY, []);
  return Array.isArray(all) ? all.filter((c) => c && c.baseUrl) : [];
}

async function save(state, all) { await state.update(KEY, all); }

/** Add or update a server; `model` is put first in its list. */
async function remember(state, { apiType, baseUrl, model, models = [], maxContextChars, autocompleteMode }) {
  const b = clean(baseUrl);
  if (!b) return;
  const all = list(state);
  let c = all.find((x) => x.baseUrl === b);
  if (!c) { c = { baseUrl: b, models: [] }; all.push(c); }
  const p = providerOf(b);
  Object.assign(c, { apiType: apiType || c.apiType || 'openai', provider: p.id, name: p.name });
  if (maxContextChars) c.maxContextChars = maxContextChars;
  if (autocompleteMode) c.autocompleteMode = autocompleteMode;
  const merged = [...new Set([...(model ? [model] : []), ...c.models, ...models])];
  c.models = merged.slice(0, 40);
  await save(state, all);
}

/** Make sure the server in the settings is on the list (first run, or set by hand). */
async function rememberCurrent(state) {
  if (switching) return;
  const cfg = vscode.workspace.getConfiguration('glazecode');
  const c = providers.config();
  if (!c.baseUrl || !c.chatModel) return;
  await remember(state, { apiType: c.apiType, baseUrl: c.baseUrl, model: c.chatModel, maxContextChars: cfg.get('maxContextChars'), autocompleteMode: cfg.get('autocomplete.mode') });
  if (secrets && Object.keys(c.extraHeaders).length) await secrets.store(headersKey(c.baseUrl), JSON.stringify(c.extraHeaders));
}

async function forget(state, baseUrl) {
  const b = clean(baseUrl);
  await save(state, list(state).filter((x) => x.baseUrl !== b));
  if (secrets) await secrets.delete(headersKey(b));
}

async function storedHeaders(baseUrl) {
  if (!secrets) return {};
  try { return JSON.parse((await secrets.get(headersKey(baseUrl))) || '{}') || {}; } catch { return {}; }
}

/** Ask the server which models it has now. Big cloud catalogues are cut to the ones that suit code. */
async function refresh(state, baseUrl) {
  const all = list(state);
  const c = all.find((x) => x.baseUrl === clean(baseUrl));
  if (!c) return null;
  const key = await providers.getApiKey(c.baseUrl);
  const ids = await Promise.race([
    providers.listModels(c.apiType, c.baseUrl, key, await storedHeaders(c.baseUrl)),
    new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 5000)),
  ]);
  const p = localai.CLOUD.find((x) => x.id === c.provider);
  const current = providers.config().baseUrl === c.baseUrl ? providers.config().chatModel : '';
  if (openrouter.is(c.baseUrl)) {
    // the free ones, best first. On automatic, models that cost money aren't even in the menu, so none is picked by accident
    const free = [openrouter.AUTO, ...openrouter.names()];
    const own = current === openrouter.AUTO ? [] : [...(current ? [current] : []), ...c.models.filter((m) => ids.includes(m))];
    c.models = [...new Set([...free, ...own])].slice(0, 40);
    c.checked = Date.now();
    await save(state, all);
    return c;
  }
  // OpenAI lists a plan's models best first, so that order is kept
  const fresh = p ? localai.sortModels(p, ids).slice(0, 12) : c.provider === 'chatgpt' || c.provider === 'copilot' ? ids.slice(0, 16) : ids.slice().sort().slice(0, 40);
  // keep models picked earlier even if the short list leaves them out
  c.models = [...new Set([...(current ? [current] : []), ...fresh, ...c.models.filter((m) => ids.includes(m))])].slice(0, 40);
  c.checked = Date.now();
  await save(state, all);
  return c;
}

/** Switch the chat to another server and model. Headers of the server we leave are kept for later. */
async function use(state, baseUrl, model) {
  const cfg = vscode.workspace.getConfiguration('glazecode');
  const now = providers.config();
  const c = list(state).find((x) => x.baseUrl === clean(baseUrl));
  if (!c || !model) return false;
  const G = vscode.ConfigurationTarget.Global;
  switching = true;
  try {
    if (now.baseUrl !== c.baseUrl) {
      if (secrets && now.baseUrl) {
        if (Object.keys(now.extraHeaders).length) await secrets.store(headersKey(now.baseUrl), JSON.stringify(now.extraHeaders));
        else await secrets.delete(headersKey(now.baseUrl));
      }
      const headers = await storedHeaders(c.baseUrl);
      await cfg.update('extraHeaders', Object.keys(headers).length ? headers : undefined, G);
      await cfg.update('apiType', c.apiType, G);
      await cfg.update('baseUrl', c.baseUrl, G);
      if (c.maxContextChars) await cfg.update('maxContextChars', c.maxContextChars, G);
      await cfg.update('autocomplete.model', '', G);
      if (c.autocompleteMode) await cfg.update('autocomplete.mode', c.autocompleteMode, G);
    }
    await cfg.update('chatModel', model, G);
  } finally { switching = false; }
  await remember(state, { baseUrl: c.baseUrl, model });
  return true;
}

/** Everything a single request to a remembered server needs (key is looked up by address). */
async function server(state, baseUrl) {
  const c = list(state).find((x) => x.baseUrl === clean(baseUrl));
  if (!c) return null;
  return { apiType: c.apiType, baseUrl: c.baseUrl, extraHeaders: await storedHeaders(c.baseUrl) };
}

/** What the chat's model menu shows. */
function menu(state) {
  const now = providers.config();
  return list(state).map((c) => {
    const p = localai.CLOUD.find((x) => x.id === c.provider) || providerOf(c.baseUrl);
    return { baseUrl: c.baseUrl, name: c.name, color: p.color, icon: p.icon || '', models: c.models, current: c.baseUrl === now.baseUrl ? now.chatModel : '' };
  });
}

module.exports = { init, list, remember, rememberCurrent, forget, refresh, use, menu, server, providerOf };
