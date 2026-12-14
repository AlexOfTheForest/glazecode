// Sign in with ChatGPT: use a ChatGPT plan (Plus, Pro, Business, Go) instead of an API key.
// This is OpenAI's sign-in for open-source apps (developers.openai.com/siwc). The browser signs in on
// auth.openai.com and hands a one-time code back to a listener on 127.0.0.1, so Glazecode never sees the
// password. Tokens stay in the OS secret store, are refreshed before they run out, and never reach the log.
const vscode = require('vscode');
const http = require('http');
const crypto = require('crypto');
const log = require('./log');

const AUTH = 'https://auth.openai.com';
const API = 'https://api.openai.com/v1';
const ID = 'https://api.openai.com/v1#chatgpt-plan'; // the connection's address, kept apart from an OpenAI API key
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const CALLBACK = '/auth/callback';
const PORT = 1455; // any free port works, only the port may change between sign-ins
const USAGE_URL = 'https://chatgpt.com/settings/usage';
const SESSION = 'glazecode.chatgpt.session';
const CLIENT = 'glazecode.chatgpt.clientId';
const HOST = 'glazecode.chatgpt.hostId';

let context;
function init(ctx) { context = ctx; }

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n = 32) => b64url(crypto.randomBytes(n));

class SignInNeeded extends Error {
  constructor(msg) { super(msg || 'Your ChatGPT sign-in has ended. Sign in again in Settings → AI setup.'); this.name = 'SignInNeeded'; this.status = 401; this.plan = true; this.signInLabel = 'Sign in with ChatGPT'; }
}

/** The address the browser opens. Pure, so the self-test can check it. */
function authorizeUrl({ clientId, hostId, redirectUri, challenge, state, nonce, register, idTokenHint }) {
  const q = new URLSearchParams({
    client_id: clientId,
    ext_agent_host_id: hostId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SCOPE,
    resource: API,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    nonce,
  });
  if (register) q.set('agent_name_hint', 'Glazecode');
  else if (idTokenHint) q.set('id_token_hint', idTokenHint);
  return `${AUTH}/api/accounts/authorize?${q}`;
}

async function hostId() {
  let id = context.globalState.get(HOST);
  if (!id) { id = `urn:uuid:${crypto.randomUUID()}`; await context.globalState.update(HOST, id); }
  return id;
}

async function session() {
  try { return JSON.parse((await context.secrets.get(SESSION)) || 'null'); } catch { return null; }
}
async function saveSession(s) {
  if (s) await context.secrets.store(SESSION, JSON.stringify(s));
  else await context.secrets.delete(SESSION);
}

let discovery;
async function openid() {
  if (!discovery) {
    const res = await fetch(`${AUTH}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`auth.openai.com answered ${res.status}`);
    discovery = await res.json();
  }
  return discovery;
}

/** Token requests show up in the traffic log too, but only which grant was asked for: codes and tokens stay out. */
async function tokenRequest(fields, purpose) {
  const url = `${AUTH}/api/accounts/oauth/token`;
  const entry = log.start({ purpose, url, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: { grant_type: fields.grant_type, client_id: fields.client_id, resource: fields.resource } });
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields), signal: AbortSignal.timeout(20000) });
  } catch (e) {
    log.finish(entry, { error: e.message });
    throw new Error(`Could not reach auth.openai.com (${(e.cause && e.cause.code) || e.message}).`);
  }
  const j = await res.json().catch(() => ({}));
  log.finish(entry, { status: res.status, response: res.ok ? `granted: ${j.scope || ''}` : JSON.stringify(j).slice(0, 400) });
  if (!res.ok) { const e = new Error(j.error_description || j.error || `HTTP ${res.status}`); e.code = j.error; e.status = res.status; throw e; }
  return j;
}

/** Check the ID token's signature and claims, then return its claims. */
async function verifyIdToken(idToken, clientId, nonce) {
  const [h, p, s] = String(idToken || '').split('.');
  if (!s) throw new Error('OpenAI sent no ID token.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  const conf = await openid();
  const jwks = await (await fetch(conf.jwks_uri, { signal: AbortSignal.timeout(10000) })).json();
  const jwk = (jwks.keys || []).find((k) => k.kid === header.kid);
  if (!jwk || header.alg !== 'RS256') throw new Error('The ID token is signed with an unknown key.');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(s, 'base64url'));
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!ok || claims.iss !== conf.issuer || !aud.includes(clientId) || claims.nonce !== nonce || claims.exp * 1000 < Date.now() - 60000) {
    throw new Error('The sign-in answer did not check out, so it was ignored. Please try again.');
  }
  return claims;
}

const PAGE = (title, text) => `<!DOCTYPE html><meta charset="utf-8"><title>${title}</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#0d0c0b;color:#f3efe7;font:16px 'Segoe UI',sans-serif">
<div style="text-align:center"><h2 style="margin:0 0 8px">${title}</h2><p style="color:#a8a29a;margin:0">${text}</p></div>`;

/** Start listening on 127.0.0.1, on 1455 or, if that's taken, any free port. */
async function openListener() {
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', (e) => {
      if (e.code !== 'EADDRINUSE') return reject(e);
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    server.listen(PORT, '127.0.0.1', resolve);
  });
  return server;
}

/** Wait for the browser to come back with a code. Closes the listener either way. */
function waitForCode(server, expectedState, signal) {
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (err, val) => {
      clearTimeout(timer);
      server.close();
      if (err) reject(err); else resolve(val);
    };
    server.on('request', (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== CALLBACK) { res.writeHead(404).end(); return; }
      const q = u.searchParams;
      const fail = (msg) => {
        res.writeHead(400, { 'Content-Type': 'text/html' }).end(PAGE('Sign-in didn\'t finish', 'You can close this tab and try again in Glazecode.'));
        finish(new Error(msg));
      };
      if (q.get('state') !== expectedState) return fail('The sign-in answer did not match this request.');
      if (q.get('error')) return fail(q.get('error_description') || q.get('error'));
      if (!q.get('code')) return fail('OpenAI sent no sign-in code.');
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE('You\'re signed in', 'You can close this tab and go back to Glazecode.'));
      finish(null, { code: q.get('code'), clientId: q.get('client_id'), scope: q.get('scope') || '' });
    });
    timer = setTimeout(() => finish(new Error('Sign-in timed out. Please try again.')), 5 * 60 * 1000);
    if (signal) signal.addEventListener('abort', () => finish(Object.assign(new Error('Sign-in cancelled.'), { cancelled: true })), { once: true });
  });
}

/** Open the browser, wait for the answer, and store the session. Returns { email }. */
async function signIn(signal) {
  const host = await hostId();
  const saved = context.globalState.get(CLIENT);
  const register = !saved;
  const verifier = random(48);
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = random(), nonce = random();
  const old = await session();

  const server = await openListener(); // listen before the browser opens
  const waiting = waitForCode(server, state, signal);
  const redirectUri = `http://127.0.0.1:${server.address().port}${CALLBACK}`;
  const url = authorizeUrl({ clientId: saved || 'dynamic_agent_client', hostId: host, redirectUri, challenge, state, nonce, register, idTokenHint: old && old.idToken });
  await vscode.env.openExternal(vscode.Uri.parse(url));
  const answer = await waiting;

  if (register && !answer.clientId) throw new Error('OpenAI did not finish registering Glazecode. Please try again.');
  if (!register && answer.clientId && answer.clientId !== saved) throw new Error('The sign-in answer came for a different app, so it was ignored.');
  const clientId = saved || answer.clientId;

  const t = await tokenRequest({ grant_type: 'authorization_code', client_id: clientId, code: answer.code, code_verifier: verifier, redirect_uri: redirectUri, resource: API }, 'ChatGPT sign-in');
  const claims = await verifyIdToken(t.id_token, clientId, nonce);
  if (register) await context.globalState.update(CLIENT, clientId);
  const scope = t.scope || answer.scope;
  const s = {
    access: t.access_token, refresh: t.refresh_token, idToken: t.id_token,
    expiresAt: Date.now() + (t.expires_in || 3600) * 1000,
    earliestRefresh: t.earliest_refresh_at ? new Date(t.earliest_refresh_at * (t.earliest_refresh_at < 1e12 ? 1000 : 1)).getTime() : 0,
    planUsage: scope.split(/[\s+]+/).includes(PLAN_SCOPE),
    email: claims.email || '', sub: claims.sub,
  };
  await saveSession(s);
  if (!s.planUsage) throw new Error('You signed in, but OpenAI didn\'t allow Glazecode to use your ChatGPT plan. Plan usage needs a Plus, Pro, Business or Go plan.');
  return { email: s.email };
}

let refreshing = null;
async function refresh(s) {
  const clientId = context.globalState.get(CLIENT);
  try {
    const t = await tokenRequest({ grant_type: 'refresh_token', client_id: clientId, refresh_token: s.refresh, resource: API }, 'ChatGPT sign-in refresh');
    const scope = t.scope || '';
    const next = {
      ...s, access: t.access_token, refresh: t.refresh_token || s.refresh, idToken: t.id_token || s.idToken,
      expiresAt: Date.now() + (t.expires_in || 3600) * 1000,
      earliestRefresh: t.earliest_refresh_at ? new Date(t.earliest_refresh_at * (t.earliest_refresh_at < 1e12 ? 1000 : 1)).getTime() : 0,
      planUsage: scope ? scope.split(/\s+/).includes(PLAN_SCOPE) : s.planUsage,
    };
    await saveSession(next);
    return next;
  } catch (e) {
    if (/invalid_grant|invalid_refresh_token|token_expired|refresh_token_(expired|invalidated|reused)/.test(e.code || '')) {
      await saveSession({ ...s, access: '', refresh: '' });
      throw new SignInNeeded();
    }
    throw e;
  }
}

/** A valid access token, refreshed first when it's about to run out. */
async function token() {
  let s = await session();
  if (!s || !s.refresh) throw new SignInNeeded(s ? undefined : 'You\'re not signed in with ChatGPT. Sign in in Settings → AI setup.');
  if (!s.planUsage) throw new SignInNeeded('OpenAI didn\'t allow Glazecode to use your ChatGPT plan. Plan usage needs a Plus, Pro, Business or Go plan.');
  if (s.expiresAt - Date.now() < 120000 && Date.now() >= (s.earliestRefresh || 0)) {
    refreshing = refreshing || refresh(s).finally(() => { refreshing = null; });
    s = await refreshing;
  }
  return s.access;
}

async function status() {
  const s = await session();
  return s && s.refresh ? { signedIn: true, email: s.email, planUsage: !!s.planUsage } : { signedIn: false };
}

/** Stop using the plan: revoke the refresh token at OpenAI, then forget it here. Returns false if OpenAI couldn't confirm. */
async function signOut() {
  const s = await session();
  await saveSession(null);
  if (!s || !s.refresh) return true;
  try {
    const conf = await openid();
    const res = await fetch(conf.revocation_endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: s.refresh, token_type_hint: 'refresh_token', client_id: context.globalState.get(CLIENT) || '' }),
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch { return false; }
}

/** The models this plan can use, in OpenAI's order. */
async function listModels() {
  const url = `${API}/models`;
  const headers = { Authorization: `Bearer ${await token()}` };
  const entry = log.start({ purpose: 'list models', method: 'GET', url, headers });
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw await explain(res);
    const j = await res.json();
    const ids = (j.models || j.data || []).filter((m) => !m.visibility || m.visibility === 'list').map((m) => m.slug || m.id).filter(Boolean);
    log.finish(entry, { status: res.status, response: ids.join('\n') });
    return ids;
  } catch (e) {
    log.finish(entry, { error: e.message });
    throw e;
  }
}

/** Turn a refused request into a message people can act on. */
async function explain(res) {
  const text = await res.text().catch(() => '');
  let j = {};
  try { j = JSON.parse(text); } catch { /* not JSON */ }
  return errorFrom(res.status, j, text);
}
function errorFrom(status, j, text = '') {
  const err = (j && j.error) || j || {};
  const code = err.code || '';
  const MSG = {
    subscription_sharing_user_not_eligible: 'Your ChatGPT plan can\'t be used in other apps. Plan usage needs a Plus, Pro, Business or Go plan, and may not be available in your country yet.',
    subscription_sharing_usage_limit_exceeded: `You've reached your ChatGPT plan's limit for now. It's shared with ChatGPT and Codex. See ${USAGE_URL}`,
    subscription_sharing_usage_unavailable: 'ChatGPT plan usage is busy right now. Try again in a moment.',
    subscription_sharing_user_unavailable: 'ChatGPT plan usage is busy right now. Try again in a moment.',
    subscription_sharing_unsupported_capability: `Your ChatGPT plan doesn't support "${err.param || 'this option'}" here.`,
    subscription_sharing_invalid_user: 'Your ChatGPT sign-in is no longer valid. Sign in again in Settings → AI setup.',
  };
  const e = new Error(MSG[code] || err.message || j.detail || `ChatGPT answered ${status || 'with an error'}${text ? `: ${text.slice(0, 300)}` : ''}`);
  e.status = status; e.code = code; e.plan = true;
  if (status === 401) { e.name = 'SignInNeeded'; e.signInLabel = 'Sign in with ChatGPT'; }
  e.retryable = status === 503 || code === 'subscription_sharing_usage_unavailable' || code === 'subscription_sharing_user_unavailable';
  if (code === 'subscription_sharing_invalid_user') { e.name = 'SignInNeeded'; saveSession(null).catch(() => {}); }
  return e;
}

/** The request body for POST /v1/responses. Plan usage refuses temperature and token limits, so they're left out. */
function responsesBody({ model, system, messages }) {
  const input = messages.map((m) => ({ role: m.role === 'system' ? 'developer' : m.role, content: m.content }));
  const body = { model, input, store: false, stream: true };
  if (system) body.instructions = system;
  return body;
}

module.exports = { init, ID, API, USAGE_URL, signIn, signOut, status, token, listModels, explain, errorFrom, responsesBody, authorizeUrl, SignInNeeded };
