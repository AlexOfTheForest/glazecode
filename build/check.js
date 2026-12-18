// Quick self-test, no editor needed:  node build/check.js
//  1. syntax-checks every JS file and parses every JSON file
//  2. verifies every command used in package.json is registered in extension.js
//  3. runs the provider code against a fake OpenAI- and Anthropic-style server
const fs = require('fs');
const path = require('path');
const http = require('http');
const Module = require('module');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const ai = path.join(root, 'ai');
let failed = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => { console.log(`  ✗ ${m}`); failed++; };

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

console.log('Syntax');
for (const f of [...walk(ai), ...walk(__dirname)]) {
  if (f.endsWith('.js')) { try { execFileSync(process.execPath, ['--check', f]); } catch { bad(`syntax: ${path.relative(root, f)}`); } }
  if (f.endsWith('.json')) { try { JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { bad(`json: ${path.relative(root, f)} ${e.message}`); } }
}
JSON.parse(fs.readFileSync(path.join(root, 'brand.json'), 'utf8'));
ok('all JS/JSON files parse');

console.log('Manifest');
const pkg = JSON.parse(fs.readFileSync(path.join(ai, 'package.json'), 'utf8'));
const src = fs.readdirSync(path.join(ai, 'src')).map((f) => fs.readFileSync(path.join(ai, 'src', f), 'utf8')).join('\n');
const declared = new Set(pkg.contributes.commands.map((c) => c.command));
const used = [
  ...pkg.contributes.keybindings.map((k) => k.command),
  ...Object.values(pkg.contributes.menus).flat().map((m) => m.command),
];
for (const c of declared) if (!src.includes(`'${c}'`)) bad(`command declared but not registered: ${c}`);
for (const c of used) if (!declared.has(c)) bad(`command used but not declared: ${c}`);
for (const t of pkg.contributes.themes) if (!fs.existsSync(path.join(ai, t.path))) bad(`theme file missing: ${t.path}`);
for (const w of pkg.contributes.walkthroughs.flatMap((w) => w.steps)) if (!fs.existsSync(path.join(ai, w.media.markdown))) bad(`walkthrough media missing: ${w.media.markdown}`);
ok('commands, themes and walkthrough files are consistent');

// ---- minimal vscode stub so providers.js / log.js run under plain node ----
const settings = { apiType: 'openai', baseUrl: '', chatModel: 'test-model', temperature: 0.2, maxTokens: 64, extraHeaders: {}, 'log.saveToDisk': false };
const secretStore = new Map();
const vscodeStub = {
  EventEmitter: class { constructor() { this.l = []; this.event = (f) => this.l.push(f); } fire(v) { this.l.forEach((f) => f(v)); } dispose() {} },
  window: { createOutputChannel: () => (vscodeStub.channel = { lines: [], appendLine(l) { this.lines.push(l); }, show() {}, dispose() {} }) },
  workspace: { getConfiguration: () => ({ get: (k, d) => (k in settings ? settings[k] : d) }) },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === 'vscode' ? vscodeStub : origLoad.call(this, req, ...rest); };
const log = require(path.join(ai, 'src', 'log.js'));
const providers = require(path.join(ai, 'src', 'providers.js'));
log.init({ globalStorageUri: { fsPath: path.join(require('os').tmpdir(), 'glazecode-check') }, subscriptions: [] });
providers.init({ secrets: { get: async (k) => secretStore.get(k), store: async (k, v) => secretStore.set(k, v), delete: async (k) => secretStore.delete(k) } });

// ---- fake model server ----
const seen = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push({ url: req.url, headers: req.headers, body: body && JSON.parse(body) });
    if (req.url.endsWith('/models')) { res.end(JSON.stringify({ data: [{ id: 'b-model' }, { id: 'a-model' }] })); return; }
    if (req.url === '/v1/completions') { res.end(JSON.stringify({ choices: [{ text: 'return a + b;' }] })); return; }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const t of ['Hel', 'lo ', 'world']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    if (req.url === '/anthropic/messages') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: message_start\ndata: {"type":"message_start"}\n\n');
      for (const t of ['Hi ', 'there']) res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } })}\n\n`);
      res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      return;
    }
    if (req.url === '/plan/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const t of String(global.planReply || '').match(/[\s\S]{1,12}/g) || []) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    if (req.url === '/chatgpt/responses') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created' })}\n\n`);
      for (const t of ['Plan ', 'works']) res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: t })}\n\n`);
      if (global.planCut) { res.end(); return; }
      res.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: {} })}\n\n`);
      return;
    }
    if (req.url === '/chatgpt-limit/responses') {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } }));
      return;
    }
    if (req.url === '/cf/chat/completions') { res.writeHead(502, { 'Content-Type': 'text/html' }); res.end('<!DOCTYPE html><html><head><title>ai.example.test | 502: Bad gateway</title></head><body><div id="cf-wrapper">...</div></body></html>'); return; }
    res.writeHead(404); res.end('{"error":"nope"}');
  });
});

(async () => {
  console.log('Providers (against a fake local server)');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    settings.baseUrl = `http://127.0.0.1:${port}/v1`;
    await providers.storeApiKey(settings.baseUrl, 'sk-secret-123');
    let finish;
    const text = await providers.chat({ messages: [{ role: 'user', content: 'hi' }], purpose: 'test', system: 'sys', onFinish: (r) => { finish = r; } });
    text === 'Hello world' ? ok('OpenAI-style streaming chat') : bad(`OpenAI chat got "${text}"`);
    finish === 'length' ? ok('detects an answer cut off by the token limit') : bad(`finish reason: ${finish}`);
    const last = seen[seen.length - 1];
    last.headers.authorization === 'Bearer sk-secret-123' ? ok('API key sent as Bearer token') : bad('API key header missing');
    last.body.messages[0].role === 'system' ? ok('system prompt sent first') : bad('system prompt missing');

    {
      const keep = settings.baseUrl;
      settings.baseUrl = `http://127.0.0.1:${port}/cf`;
      try { await providers.chat({ messages: [{ role: 'user', content: 'hi' }] }); bad('502 not raised'); } catch (e) {
        e.retryable && /Cloudflare says: "ai.example.test \| 502: Bad gateway"/.test(e.message) && !e.message.includes('<html') ? ok('Cloudflare 502 page -> one readable line, marked for retry') : bad(`502 message: ${e.message}`);
      }
      settings.baseUrl = keep;
    }
    const fim = await providers.completeFim({ prompt: 'function add(a, b) {', suffix: '}', model: 'test-model' });
    fim === 'return a + b;' ? ok('fill-in-the-middle completion') : bad(`FIM got "${fim}"`);

    {
      // "Best free AI" on OpenRouter: only free models, best first, and the next one when a model can't answer
      const or = require(path.join(ai, 'src', 'openrouter.js'));
      const expect = (c, m) => (c ? ok(m) : bad(m));
      const free = { prompt: '0', completion: '0' };
      const tested = (n) => ({ artificial_analysis: { intelligence_index: n } });
      const catalogue = [
        { id: 'a/small-9b:free', context_length: 64000, pricing: free, benchmarks: tested(6) },
        { id: 'a/best:free', context_length: 64000, pricing: free, benchmarks: tested(32), top_provider: { max_completion_tokens: 5000 } },
        { id: 'a/good:free', context_length: 64000, pricing: free, benchmarks: tested(14) },
        { id: 'a/untested:free', context_length: 64000, pricing: free },
        { id: 'a/paid', context_length: 64000, pricing: { prompt: '0.000003', completion: '0.00001' }, benchmarks: tested(70) },
        { id: 'a/per-request:free', context_length: 64000, pricing: { ...free, request: '0.1' }, benchmarks: tested(60) },
        { id: 'a/not-free-anymore:free', context_length: 64000, pricing: { prompt: '0.000001', completion: '0' }, benchmarks: tested(60) },
        { id: 'a/no-price:free', context_length: 64000, pricing: {}, benchmarks: tested(60) },
        { id: '~a/best-latest:free', context_length: 64000, pricing: free, benchmarks: tested(60) },
        { id: 'a/tiny-1.7b:free', context_length: 64000, pricing: free, benchmarks: tested(60) },
        { id: 'a/songs:free', context_length: 64000, pricing: free, architecture: { output_modalities: ['text', 'audio'] } },
        { id: 'a/over:free', context_length: 64000, pricing: free, expiration_date: '2020-01-01', benchmarks: tested(60) },
      ];
      const asked = [];
      let act = {};
      const say = (res, t, key = 'content') => res.write(`data: ${JSON.stringify({ choices: [{ delta: { [key]: t } }] })}\n\n`);
      const fake = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          if (req.url === '/models') return res.end(JSON.stringify({ data: catalogue }));
          if (req.url === '/key') { res.statusCode = /good-key/.test(req.headers.authorization) ? 200 : 401; return res.end(JSON.stringify({ data: { free_model_daily_requests: { limit: 50 } } })); }
          const b = JSON.parse(body);
          asked.push(b);
          const a = act[b.model];
          if (a && a.status) { res.writeHead(a.status, a.headers || {}); return res.end(JSON.stringify({ error: { code: a.status, message: a.message || 'no' } })); }
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          if (a && a.think) say(res, a.think, 'reasoning');
          if (a && a.text) say(res, a.text);
          if (a) return res.end(a.empty ? 'data: [DONE]\n\n' : `data: ${JSON.stringify({ error: { code: 502, message: 'provider gone' } })}\n\n`);
          say(res, 'hmm', 'reasoning');
          say(res, `from ${b.model}`);
          return res.end('data: [DONE]\n\n');
        });
      });
      await new Promise((r) => fake.listen(0, '127.0.0.1', r));
      const keep = { baseUrl: settings.baseUrl, chatModel: settings.chatModel };
      process.env.GLAZECODE_TEST_OPENROUTER = `http://127.0.0.1:${fake.address().port}`;
      Object.assign(settings, { baseUrl: process.env.GLAZECODE_TEST_OPENROUTER, chatModel: or.AUTO });
      const ask = async (plan = {}) => {
        or.reset(); asked.length = 0; act = plan;
        const used = [];
        let finishes = 0;
        try {
          const text = await providers.chat({ messages: [{ role: 'user', content: 'hi' }], purpose: 'test', onModel: (m) => used.push(m), onFinish: () => { finishes++; } });
          return { text, used, finishes };
        } catch (error) { return { error, used, finishes }; }
      };
      try {
        const ids = await providers.listModels('openai', settings.baseUrl, '');
        expect(ids[0] === or.AUTO && or.names().join() === 'a/best:free,a/good:free,a/small-9b:free,a/untested:free', `free AI: only models that cost nothing, best first (got ${or.names().join()})`);
        let r = await ask();
        const sent = asked[0];
        expect(r.text === '<think>hmm</think>\nfrom a/best:free' && asked.length === 1 && sent.model === 'a/best:free', 'free AI: the best free model answers');
        expect(asked.every((b) => JSON.stringify(b.provider.max_price) === '{"prompt":0,"completion":0,"request":0}' && !b.models) && sent.max_tokens === 5000, 'free AI: every request has a price limit of 0 and keeps to the model\'s token limit');
        r = await ask({ 'a/best:free': { status: 429 }, 'a/good:free': { think: 'let me see' } });
        expect(r.text === '<think>let me seehmm</think>\nfrom a/small-9b:free' && r.used.length === 3 && r.finishes === 1, `free AI: a busy or broken model is skipped, its thinking never ends up in the answer (got ${JSON.stringify(r.text)})`);
        asked.length = 0;
        await providers.chat({ messages: [{ role: 'user', content: 'again' }], purpose: 'test' });
        expect(asked.length === 1 && asked[0].model === 'a/small-9b:free', 'free AI: a model that just failed is left alone for a while');
        r = await ask({ 'a/best:free': { empty: true } });
        expect(/from a\/good:free$/.test(r.text), 'free AI: an empty answer goes to the next model');
        r = await ask({ 'a/best:free': { text: 'half an ans' } });
        expect(r.error && r.error.retryable && asked.length === 1, 'free AI: an answer that breaks off is never mixed with another model\'s');
        r = await ask({ 'a/best:free': { status: 429, headers: { 'X-RateLimit-Reset': String(Date.now() + 5 * 3600 * 1000) } } });
        expect(r.error && r.error.plan && !r.error.retryable && asked.length === 1 && /used up/.test(r.error.message), 'free AI: when the free requests of the day are used up it says so and stops trying');
        r = await ask({ 'a/best:free': { status: 429, headers: { 'X-RateLimit-Reset': String(Date.now() + 30 * 1000) } } });
        expect(r.error && r.error.retryable && asked.length === 1, 'free AI: the limit per minute waits instead of trying other models');
        r = await ask({ 'a/best:free': { status: 401 } });
        expect(providers.isAuthError(r.error) && asked.length === 1, 'free AI: a refused key asks for a new one');
        const all = (x) => Object.fromEntries(or.names().map((m) => [m, x]));
        r = await ask(all({ status: 404, message: 'No endpoints found matching your data policy' }));
        expect(r.error && /settings\/privacy/.test(r.error.message), 'free AI: blocked by the account\'s privacy settings, says where to change it');
        r = await ask(all({ status: 503 }));
        const first = asked.length;
        await providers.chat({ messages: [{ role: 'user', content: 'again' }], purpose: 'test' }).catch(() => {});
        expect(r.error && r.error.retryable && first === 4 && asked.length === first + 2, 'free AI: when every model is busy, trying again costs few requests');
        let refused = null;
        try { await providers.checkOpenRouterKey(settings.baseUrl, 'bad'); } catch (e) { refused = e; }
        expect(providers.isAuthError(refused) && await providers.checkOpenRouterKey(settings.baseUrl, 'good-key') === 50, 'free AI: the key is checked when connecting');
        expect(!or.isAuto('https://example.com/v1', or.AUTO) && fs.readFileSync(path.join(ai, 'media', 'chat.js'), 'utf8').includes(`'${or.AUTO}'`), 'free AI: only on OpenRouter, and the chat knows its name');
      } finally {
        Object.assign(settings, keep);
        delete process.env.GLAZECODE_TEST_OPENROUTER;
        or.reset();
        fake.close();
      }
    }

    const models = await providers.listModels('openai', settings.baseUrl, '');
    models.join(',') === 'a-model,b-model' ? ok('model listing (sorted)') : bad(`models: ${models}`);

    settings.apiType = 'anthropic';
    settings.baseUrl = `http://127.0.0.1:${port}/anthropic`;
    await providers.storeApiKey(settings.baseUrl, 'ant-key');
    const a = await providers.chat({ messages: [{ role: 'user', content: 'hi' }], purpose: 'test', system: 'sys' });
    a === 'Hi there' ? ok('Anthropic-style streaming chat') : bad(`Anthropic chat got "${a}"`);
    const al = seen[seen.length - 1];
    al.headers['x-api-key'] === 'ant-key' && al.body.system === 'sys' ? ok('Anthropic key + system field') : bad('Anthropic headers/body wrong');

    {
      // ChatGPT plan: Responses API with a bearer token from the sign-in, no temperature or token limit
      const gpt = require(path.join(ai, 'src', 'chatgpt.js'));
      const u = new URL(gpt.authorizeUrl({ clientId: 'dynamic_agent_client', hostId: 'urn:uuid:x', redirectUri: 'http://127.0.0.1:1455/auth/callback', challenge: 'c', state: 's', nonce: 'n', register: true }));
      const q = u.searchParams;
      u.host === 'auth.openai.com' && q.get('code_challenge_method') === 'S256' && q.get('scope').includes('chatgpt.tokens.use.direct') && q.get('agent_name_hint') === 'Glazecode' && q.get('resource') === 'https://api.openai.com/v1'
        ? ok('ChatGPT sign-in address has PKCE, the plan scope and the app name') : bad(`authorize url: ${u}`);
      const keepApi = gpt.API;
      secretStore.set('glazecode.chatgpt.session', JSON.stringify({ access: 'plan-token-xyz', refresh: 'r', expiresAt: Date.now() + 3600e3, planUsage: true }));
      settings.apiType = 'chatgpt';
      settings.baseUrl = gpt.ID;
      gpt.API = `http://127.0.0.1:${port}/chatgpt`;
      let fin;
      const t = await providers.chat({ messages: [{ role: 'system', content: 'note' }, { role: 'user', content: 'hi' }], purpose: 'test', system: 'sys', onFinish: (r) => { fin = r; } });
      const pl = seen[seen.length - 1];
      t === 'Plan works' && fin === 'stop' ? ok('ChatGPT plan streaming chat') : bad(`plan chat got "${t}" (${fin})`);
      pl.headers.authorization === 'Bearer plan-token-xyz' && pl.body.instructions === 'sys' && pl.body.store === false && !('temperature' in pl.body) && !('max_output_tokens' in pl.body) && pl.body.input[0].role === 'developer'
        ? ok('plan request: bearer token, instructions, store off, no refused options') : bad(`plan request: ${JSON.stringify(pl.body)}`);
      global.planCut = true;
      try { await providers.chat({ messages: [{ role: 'user', content: 'hi' }], purpose: 'test' }); bad('cut plan stream not raised'); }
      catch (e) { e.retryable ? ok('plan stream without response.completed counts as failed') : bad(`cut stream: ${e.message}`); }
      global.planCut = false;
      gpt.API = `http://127.0.0.1:${port}/chatgpt-limit`;
      try { await providers.chat({ messages: [{ role: 'user', content: 'hi' }], purpose: 'test' }); bad('plan limit not raised'); }
      catch (e) { e.plan && e.status === 429 && /chatgpt\.com\/settings\/usage/.test(e.message) ? ok('plan limit explained with a link to usage') : bad(`plan limit: ${e.message}`); }
      secretStore.delete('glazecode.chatgpt.session');
      try { await providers.chat({ messages: [{ role: 'user', content: 'hi' }], purpose: 'test' }); bad('signed-out plan not raised'); }
      catch (e) { e.name === 'SignInNeeded' && e.plan ? ok('signed out: asks to sign in, not for an API key') : bad(`signed out: ${e.name} ${e.message}`); }
      gpt.API = keepApi;
      const leaked = vscodeStub.channel.lines.join('\n').includes('plan-token-xyz');
      !leaked ? ok('plan token never written to the traffic log') : bad('plan token leaked into the log');
      settings.apiType = 'anthropic';
    }

    {
      // GitHub Copilot: the add-on is unpacked by our own small tar reader, so test it on a hand-made package
      const cop = require(path.join(ai, 'src', 'copilot.js'));
      const zlib = require('zlib');
      const os = require('os');
      const block = (name, body, type = '0', prefix = '') => {
        const h = Buffer.alloc(512);
        h.write(name, 0, 100); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
        h.write(body.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136);
        h.write(type, 156); h.write('ustar\0' + '00', 257); if (prefix) h.write(prefix, 345, 155);
        h.fill(' ', 148, 156);
        let sum = 0; for (const b of h) sum += b;
        h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
        const data = Buffer.from(body);
        return Buffer.concat([h, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
      };
      const longName = 'package/' + 'deep/'.repeat(30) + 'file.js';
      const pax = `${('path=' + longName).length + 4} path=${longName}\n`;
      const tar = (entries) => zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glz-tar-'));
      const good = path.join(tmp, 'good.tgz');
      fs.writeFileSync(good, tar([block('package/package.json', '{"name":"x"}'), block('index.js', 'module.exports = 1;', '0', 'package/lib'), block('PaxHeader', pax, 'x'), block('ignored', 'long'), block('package/empty.txt', '')]));
      await cop.untar(good, path.join(tmp, 'out'));
      const read = (p) => { try { return fs.readFileSync(path.join(tmp, 'out', p), 'utf8'); } catch { return null; } };
      read('package.json') === '{"name":"x"}' && read('lib/index.js') === 'module.exports = 1;' && read(longName.slice(8)) === 'long' && read('empty.txt') === ''
        ? ok('copilot: add-on unpacker handles plain, prefixed, long and empty file names') : bad('copilot: unpacked files are wrong');
      const evil = path.join(tmp, 'evil.tgz');
      fs.writeFileSync(evil, tar([block('package/../../escaped.txt', 'gotcha')]));
      let refused = false;
      try { await cop.untar(evil, path.join(tmp, 'out2')); } catch (e) { refused = /outside/.test(e.message); }
      refused && !fs.existsSync(path.join(tmp, 'escaped.txt')) && !fs.existsSync(path.join(os.tmpdir(), 'escaped.txt'))
        ? ok('copilot: a package that tries to write outside its folder is refused') : bad('copilot: path escape was not refused');
      fs.rmSync(tmp, { recursive: true, force: true });

      cop.PACKAGES.every(([, , i]) => /^sha512-[A-Za-z0-9+/]{86}==$/.test(i)) && !cop.PACKAGES.some(([n]) => /koffi/.test(n))
        ? ok('copilot: every add-on package is pinned to a SHA-512, no native FFI package') : bad('copilot: package list');
      const one = cop.prompt([{ role: 'user', content: 'hi' }]);
      const many = cop.prompt([{ role: 'user', content: 'make a page' }, { role: 'assistant', content: 'done' }, { role: 'user', content: 'make it blue' }]);
      one === 'hi' && /<user>\nmake a page\n<\/user>/.test(many) && /<assistant>\ndone/.test(many) && many.trim().endsWith('make it blue')
        ? ok('copilot: earlier turns go into the prompt, the new message comes last') : bad(`copilot prompt: ${many}`);
      const auth = cop.explain({ errorType: 'authentication', message: 'no' });
      const quota = cop.explain({ errorType: 'quota', errorCode: 'quota_exceeded', message: '402' });
      const rate = cop.explain({ errorType: 'rate_limit', message: 'slow down' });
      auth.name === 'SignInNeeded' && auth.signInLabel === 'Sign in to GitHub' && quota.plan && /settings\/copilot/.test(quota.message) && rate.retryable
        ? ok('copilot: sign-in, allowance and rate-limit errors get their own messages') : bad('copilot: error mapping');
      cop.init({ globalStorageUri: { fsPath: path.join(os.tmpdir(), 'glz-no-copilot') }, secrets: { get: async () => undefined } });
      settings.apiType = 'copilot'; settings.baseUrl = cop.ID;
      try { await providers.chat({ messages: [{ role: 'user', content: 'hi' }], purpose: 'test' }); bad('copilot without add-on should fail'); }
      catch (e) { e.plan && /isn't set up|Sign in/.test(e.message) ? ok('copilot: without the add-on or a sign-in, the chat says what to do') : bad(`copilot not set up: ${e.message}`); }
      settings.apiType = 'anthropic';
    }

    settings.baseUrl = `http://127.0.0.1:${port}/missing`;
    try { await providers.chat({ messages: [{ role: 'user', content: 'x' }], purpose: 'test' }); bad('404 should throw'); }
    catch (e) { /HTTP 404/.test(e.message) ? ok('HTTP errors surface with status') : bad(`error: ${e.message}`); }

    settings.baseUrl = 'http://127.0.0.1:1/v1';
    settings.apiType = 'openai';
    try { await providers.chat({ messages: [{ role: 'user', content: 'x' }], purpose: 'test' }); bad('unreachable should throw'); }
    catch (e) { /Could not reach/.test(e.message) ? ok('friendly message when server is down') : bad(`error: ${e.message}`); }

    const logText = vscodeStub.channel.lines.join('\n');
    !logText.includes('sk-secret-123') && !logText.includes('ant-key') && logText.includes('***redacted***')
      ? ok('API keys are redacted in the traffic log') : bad('API key leaked into the log');
    log.count() >= 6 ? ok(`traffic log recorded ${log.count()} requests`) : bad('log count too low');

    const { newer } = require(path.join(ai, 'src', 'updater.js'));
    {
      const { ready } = require(path.join(ai, 'src', 'updater.js'));
      const files = [{ name: 'Glazecode-Setup-x64-0.4.0.exe' }, { name: 'Glazecode-win32-x64-0.4.0-portable.zip' }, { name: 'SHA256SUMS.txt' }];
      !ready([], true) && !ready([{ name: 'Glazecode-Setup-x64-0.4.0.exe' }], true) && ready(files, true) && ready(files.slice(1, 2), false) && !ready([], false)
        ? ok('updater: a new version is offered only once its installer is attached') : bad('updater: ready');
    }
    newer('0.2.0', '0.1.9') && newer('1.10.0', '1.9.3') && !newer('0.1.0', '0.1.0') && !newer('0.1.0', '0.2.0')
      ? ok('updater version comparison') : bad('updater version comparison');
    {
      const upSrc = fs.readFileSync(path.join(ai, 'src', 'updater.js'), 'utf8');
      const chatSrc = fs.readFileSync(path.join(ai, 'src', 'chat.js'), 'utf8');
      const chatUi = fs.readFileSync(path.join(ai, 'media', 'chat.js'), 'utf8');
      /setTimeout\(\(\) => auto\(\) && check\(false\), \d{4}\)/.test(upSrc) && /StatusBarAlignment\.Left/.test(upSrc)
        ? ok('updater: checks a few seconds after every start, button at the left of the status bar') : bad('updater: start check');
      /updater\.onDidChange\(\(\) => this\.pushUpdate\(\)\)/.test(chatSrc) && /view\.badge/.test(chatSrc) && /case 'update': showUpdate\(m\)/.test(chatUi)
        ? ok('updater: the chat shows an Update banner and a badge') : bad('updater: chat banner wiring');
      /affectsConfiguration\('glazecode\.update\.checkAutomatically'\)[\s\S]{0,120}available = null/.test(upSrc)
        ? ok('updater: switching checks off hides an update that was already found') : bad('updater: off switch');
    }
    const F = require(path.join(ai, 'src', 'files.js'));
    const ans = 'Here you go:\n```html index.html\n<h1>Hi</h1>\n```\n```css:css/style.css\nh1{}\n```\n```js title="script.js"\nalert(1)\n```';
    const ex = F.extractFiles(ans).map((f) => f.path).join(',');
    ex === 'index.html,css/style.css,script.js' ? ok('files: paths from fence info') : bad(`files: got ${ex}`);
    const fb = F.extractFiles('```html\n<p>x</p>\n```\n```css\np{}\n```').map((f) => f.path).join(',');
    fb === 'index.html,style.css' ? ok('files: default names when model gives none') : bad(`files fallback: ${fb}`);
    // small models: the path in its own block, or on the line above the block
    const sm = F.extractFiles('Setting up.\n```jsx\nsrc/App.jsx\n```\n```javascript\nexport default 1;\n```\n**style.css**\n```css\np{}\n```\n### File: data/dogs.js\n```js\nexport const d = [];\n```').map((f) => f.path).join(',');
    sm === 'src/App.jsx,style.css,data/dogs.js' ? ok('files: labels small models put next to the code') : bad(`files labels: ${sm}`);
    const keep = F.extractFiles('Run this:\n```bash\nnpm test\n```\n```html index.html\n<p></p>\n```').map((f) => f.path).join(',');
    keep === 'index.html' ? ok('files: ordinary one-line blocks are not labels') : bad(`files one-line: ${keep}`);
    F.extractFiles('```js ../../evil.js\nx\n```\n```js C:/Windows/x.js\ny\n```').length === 0 ? ok('files: refuses paths outside the project') : bad('files: unsafe path accepted');
    try { F.safeJoin('C:/proj', '../x'); bad('safeJoin escape'); } catch { ok('files: safeJoin blocks escapes'); }
    const A = require(path.join(ai, 'src', 'agent.js'));
    const d = A.lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n');
    JSON.stringify(d) === JSON.stringify({ added: [1, 3], removed: [{ line: 1, lines: ['b'] }] }) ? ok('agent: line diff (+/-)') : bad(`agent diff: ${JSON.stringify(d)}`);
    A.lineDiff('', 'x\ny').added.length === 2 ? ok('agent: new file is all added') : bad('agent: new file diff');
    const live = A.parseStreaming('Sure.\n```html index.html\n<h1>Hi</h1>\n<p>par');
    live.length === 1 && live[0].content === '<h1>Hi</h1>' && !live[0].closed ? ok('agent: streams a half-written file (no partial line)') : bad(`agent stream: ${JSON.stringify(live)}`);
    const fin = A.parseStreaming('```css style.css\na{}\n```\nDone.', true);
    fin[0].closed && fin[0].content === 'a{}' ? ok('agent: closed block detected') : bad('agent closed block');
    {
      // a real qwen2.5-coder 7B repair answer: the path in its own block, then a second block opened right under it
      const dbl = 'I will update both files.\n\n\`\`\`jsx\nsrc/App.jsx\n\`\`\`jsx\nimport React from \'react\';\nexport default function App() {\n  return <main />;\n}\n\`\`\`\n\n\`\`\`jsx\nsrc/components/About.jsx\n\`\`\`jsx\nconst About = () => <section />;\nexport default About;\n\`\`\`\n\nDone.';
      const got = F.extractFiles(dbl);
      got.map((x) => x.path).join(',') === 'src/App.jsx,src/components/About.jsx' && got.every((x) => !x.content.includes('\`\`\`') && /^(import|const)/.test(x.content))
        ? ok('files: a path block with a second fence under it is one file, no fence written') : bad(`files double fence: ${JSON.stringify(got)}`);
      const st = A.parseStreaming(dbl, true).filter((b) => b.content.trim());
      st.length === 2 && st.every((b) => !b.content.includes('\`\`\`') && /^(import|const)/.test(b.content)) && /src\/App\.jsx/.test(st[0].info)
        ? ok('agent: streaming reads the double fence the same way') : bad(`agent double fence: ${JSON.stringify(st)}`);
      const half = A.parseStreaming(dbl.slice(0, dbl.indexOf('return')));
      half.length === 1 && /src\/App\.jsx/.test(half[0].info) && !half[0].content.includes('\`\`\`') ? ok('agent: ...also while it is still arriving') : bad(`agent double fence live: ${JSON.stringify(half)}`);
      F.unfence('src/a.jsx', '\`\`\`jsx\nx();\n\`\`\`\n') === 'x();\n' && F.unfence('README.md', '\`\`\`js\nx\n\`\`\`') === '\`\`\`js\nx\n\`\`\`' ? ok('files: fence lines never end up in a code file (markdown files keep theirs)') : bad('unfence');
      const H = require(path.join(ai, 'src', 'hints.js'));
      H.filesIn(['src/App.jsx:1:1 Unterminated string', 'Dev server: Failed to resolve import "./x" from "src/components/About.jsx"', 'at node_modules/react/index.js']).join(',') === 'src/App.jsx,src/components/About.jsx' ? ok('hints: the files an error list names') : bad('hints filesIn');
    }
    const ip = (before, info, content, closed = true, hints) => A.inferPath({ before, info, content, closed }, { hints });
    ip("I'll continue the App.jsx file by completing the dog facts array.", 'javascriptreact', 'const { useState } = React;\nconst App = () => {') === 'App.jsx' ? ok('agent: unlabeled block -> file named in the sentence (your screenshot case)') : bad('infer from prose');
    ip('Here:', 'jsx', '// src/components/Header.jsx\nexport default function Header() {}') === 'src/components/Header.jsx' ? ok('agent: unlabeled block -> path in first-line comment') : bad('infer from comment');
    ip('Here is the header.', 'jsx', 'src/components/Header.jsx\nexport default function Header() {}') === 'src/components/Header.jsx' ? ok('agent: unlabeled block -> bare path on the first line') : bad('infer from bare path');
    {
      const W = require('../ai/src/website');
      const r = W.repairJsx('src/components/Header.jsx', "import { Phone } from 'lucide-react';\nimport { Link } from 'react-router-dom';\nexport default function Header() {\n  return <Link to=\"#top\"><Phone /><Menu /></Link>;\n}\n");
      /import \{ Phone, Menu \} from 'lucide-react'/.test(r) && /<a href="#top">/.test(r) && !/react-router/.test(r) ? ok('website: missing icon imports added, router links made plain') : bad(`website repair: ${r}`);
      const app = W.repairJsx('src/App.jsx', "import Hero from './components/Hero';\nimport Team from './components/Team';\nexport default function App() {\n  return (\n    <main>\n      <Header />\n      <Hero />\n      <Team />\n    </main>\n  );\n}\n", (p) => p === 'src/components/Hero.jsx');
      /<Hero \/>/.test(app) && !/Team/.test(app) ? ok('website: sections that are not written yet are left out of App.jsx') : bad(`website repair app: ${app}`);
      const main = "import App from './App.jsx';\nimport './index.css';\nrender(<App />);\n";
      W.repairJsx('src/main.jsx', main, () => false) === main ? ok('website: only section imports are ever left out (main.jsx keeps App)') : bad('website repair main.jsx');
      const look = W.repairJsx('a.jsx', '<div className="absolute inset-0 opacity-50"></div><p className="text-gray-700 hover:bg-blue-600 border-gray-200 text-on-primary">x</p>');
      /absolute inset-0 opacity-50 -z-10 pointer-events-none/.test(look) && /"text-ink hover:bg-primary border-line text-ink"/.test(look) ? ok('website: decorations go behind text, stock colours become the brief\'s') : bad(`website look repair: ${look}`);
      const btn = W.repairJsx('a.jsx', '<a className="bg-surface text-on-surface px-6">x</a><b className="bg-primary text-white">y</b>');
      /"bg-surface text-ink px-6"/.test(btn) && /"bg-primary text-on-primary"/.test(btn) ? ok('website: text colour follows the element\'s own background') : bad(`website text on bg: ${btn}`);
      W.lint('src/components/Hero.jsx', '<h1>\n  Welcome to Slovak Clinic\n</h1>').length === 1 && !W.lint('src/components/Hero.jsx', '<h1>Same-day checkups in Bratislava</h1>').length ? ok('website: a greeting as the headline goes to auto-repair') : bad('website lint');
      W.language('make me a website for my slovak clinic') === 'English' && W.language('a bakery site in German') === 'German' && W.language('stránku pre moju kliniku') === 'Slovak' ? ok('website: the site\'s language is the one the user wrote in or named') : bad('website language');
      const pad = W.repairJsx('a.jsx', '<section id="s" className="bg-surface"><div className="py-24 md:py-32">a</div><div className="container py-24">b</div></section>');
      /<section id="s" className="bg-surface text-ink py-24 md:py-32">/.test(pad) && /"container mt-16"/.test(pad) && pad.match(/py-24/g).length === 1 ? ok('website: section spacing sits once on the section') : bad(`website spacing: ${pad}`);
      const card = W.repairJsx('a.jsx', '<section className="bg-primary text-on-primary"><div className="flex flex-col items-center"><h1>x</h1></div><div className="bg-white p-4 rounded-lg">hours</div></section>');
      /"bg-surface p-4 rounded-lg text-ink"/.test(card) && /"flex flex-col items-center text-center"/.test(card) ? ok('website: a card on a dark section gets readable text, centred columns centre their text') : bad(`website card: ${card}`);
      {
        let flat = 0;
        for (let n = 0; n < 40; n++) {
          const parts = W.steps({ sections: ['services', 'about', 'team', 'reviews'] }).slice(1);
          if (parts.some((p, k) => k && p.tone === parts[k - 1].tone) || parts.filter((p) => p.tone === 'primary').length !== 1) flat++;
        }
        flat === 0 ? ok('website: neighbouring sections differ and each site has one bold block') : bad(`website rhythm: ${flat} flat sites`);
      }
      const use = W.repairJsx('a.jsx', '<p>Call +421 123 456 789 or info@klinika.sk</p><a href="tel:+421123456789">+421 123 456 789</a><a href="#">Book</a>');
      /<p>Call <a href="tel:\+421123456789"/.test(use) && /mailto:info@klinika\.sk/.test(use) && !/<a href="tel:\+421123456789"><a/.test(use) && /href="#contact">Book/.test(use) ? ok('website: phone and email become links, links to nowhere go to contact') : bad(`website usable: ${use}`);
      W.lint('src/components/Contact.jsx', '<form><input /></form>').length === 1 && !W.lint('src/components/Contact.jsx', '<form onSubmit={send}><input /></form>').length ? ok('website: a form that does nothing goes to auto-repair') : bad('website form lint');
      W.pickHeadline('1. Welcome to Medika\n2. "Your health, our care"\n3. Same-day checkups in Bratislava') === 'Same-day checkups in Bratislava' ? ok('website: the first headline option that is not a greeting or slogan is used') : bad('website pickHeadline');
      const foot = '<footer className="bg-primary text-on-primary"><a className="text-on-primary">Home</a></footer>';
      W.repairJsx('src/components/Footer.jsx', foot) === foot ? ok('website: links inside a primary-coloured block keep their light text') : bad('website footer links');
      {
        const copied = 'Colours: #faf7f8, #2a1f2d, #5b2a4e, #c99b5a, #f1e9ee\nFonts: Epilogue + Literata\nSections: services, about, team, prices, reviews, faq, projects';
        const bakery = W.parseBrief('Name: Bäckerei Graz\nBusiness: Bäckerei in Graz\n' + copied, null);
        const own = W.parseBrief('Business: clinic\n' + copied.replace(/Sections:.*/, 'Sections: team, faq, reviews'), null);
        bakery.sections.join() === 'prices,gallery,about,reviews' && W.steps(bakery)[2].title === 'Menu' && own.sections.includes('team') ? ok('website: a copied section list becomes parts that fit the business (a bakery gets a menu)') : bad(`website sections: ${bakery.sections}`);
      }
      const head = W.repairJsx('src/components/Header.jsx', "const [open, setOpen] = useState(false);\nreturn <nav><a href=\"#about\" className=\"py-3\">About</a><a href=\"#x\" onClick={go}>X</a></nav>;");
      /<a href="#about" className="py-3" onClick=\{\(\) => setOpen\(false\)\}>/.test(head) && /onClick=\{go\}/.test(head) ? ok('website: tapping a link in the phone menu closes it') : bad(`website menu: ${head}`);
      {
        const b = W.parseBrief('Name: Bäckerei Graz\nBusiness: Bäckerei\nColours: #faf7f8, #2a1f2d, #5b2a4e, #c99b5a, #f1e9ee\nFonts: Epilogue + Literata\nSections: prices, about', null);
        const p = W.stepPrompt('bäckerei', b, W.steps(b), 2);
        /import \{ Croissant, Coffee \}/.test(p) && /order ahead/.test(p) && !/insurance|appointment/i.test(p) ? ok('website: a bakery gets bakery icons and actions, nothing from a clinic') : bad('website kind prompt');
      }
      {
        const src = 'const [open, setOpen] = useState(false);\nreturn <header><button aria-label="Menu" onClick={() => setOpen(!open)} className="hidden md:inline-flex p-2"><Menu /></button><div className={`absolute top-full ${open ? "block" : "hidden"}`}><a href="#about">About</a></div></header>;';
        const out = W.repairJsx('src/components/Header.jsx', src);
        /<button aria-label="Menu" onClick=\{\(\) => setOpen\(!open\)\} className="md:hidden p-2">/.test(out) && /absolute top-full md:static md:flex/.test(out) ? ok('website: the menu button is for phones and the links show as a row on wide screens') : bad(`website header: ${out}`);
        const hero = W.repairJsx('src/components/Hero.jsx', '<section id="top" className="bg-primary text-on-primary container flex gap-8 py-24"><h1>Hi</h1></section>');
        hero === '<section id="top" className="bg-primary text-on-primary py-24"><div className="container flex gap-8"><h1>Hi</h1></div></section>' ? ok('website: a coloured section reaches the window edges (container moves inside)') : bad(`website container: ${hero}`);
      }
      W.repairJsx('src/components/Reviews.jsx', '<blockquote className="font-head text-4xl md:text-5xl leading-tight">x</blockquote>') === '<blockquote className="font-head leading-tight text-xl md:text-2xl">x</blockquote>' ? ok('website: customer quotes are not set as big as headlines') : bad('website quote size');
      {
        const form = W.repairJsx('src/components/Contact.jsx', '<form onSubmit={send}><input id="email" /><input name="phone" type="text" /><input name="name" /><input type="date" /><button>Senden →</button></form>');
        form === '<form onSubmit={send}><input autoComplete="email" type="email" id="email" /><input autoComplete="tel" name="phone" type="text" /><input autoComplete="name" name="name" /><input type="date" /><button>Senden</button></form>' ? ok('website: form fields get the right phone keyboard and autofill, buttons lose the arrow') : bad(`website form fields: ${form}`);
        const css = W.themeCss({ colours: { background: '#ffffff', text: '#111111', primary: '#145c7a', accent: '#f4b942', surface: '#eeeeee' }, fonts: { head: 'Gloock', body: 'Albert Sans' } });
        {
          const warm = W.parseBrief('Name: Crumb\nBusiness: bakery\nMood: warm and friendly\nSections: prices, about', null);
          const plain = W.parseBrief('Name: X\nBusiness: y\nMood: something else', null, () => 0);
          const sigCss = W.themeCss({ ...warm, signature: 'editorial' });
          warm.signature === 'soft' && W.SIGNATURES[plain.signature] && /counter\(part/.test(sigCss) && /--radius-lg: \.375rem/.test(sigCss) && /animation-timeline: view\(\)/.test(sigCss) && /Style: Soft and round/.test(W.stepPrompt('bakery', warm, W.steps(warm), 1))
            ? ok('website: every site gets a style that fits its mood, in the CSS and in each step') : bad(`website signature: ${warm.signature} ${plain.signature}`);
          W.markHeadline('<h1 className="a">Fresh bread every morning</h1>') === '<h1 className="a">Fresh bread <em>every morning</em></h1>' && W.markHeadline('<h1>Hi {x} there</h1>') === '<h1>Hi {x} there</h1>' && W.markHeadline('<h1>One <em>two</em> three</h1>') === '<h1>One <em>two</em> three</h1>'
            ? ok('website: a plain headline gets its last words marked, others are left alone') : bad('markHeadline');
          W.buttonsOnPrimary('<section className="bg-primary"><a className="bg-primary text-on-primary">x</a><div className="bg-surface"><a className="bg-primary text-on-primary">y</a></div></section>') === '<section className="bg-primary"><a className="bg-accent text-on-accent">x</a><div className="bg-surface"><a className="bg-primary text-on-primary">y</a></div></section>'
            ? ok('website: a button on its own colour takes the accent, buttons in light cards keep theirs') : bad('buttonsOnPrimary');
          {
            const sc = W.scaffold({ ...warm, signature: 'soft' }, { title: 'Crumb', lang: 'de' });
            ['Photo', 'Marquee', 'Statement'].every((n) => sc[`src/components/${n}.jsx`]) && /class="skip-link" href="#top">Zum Inhalt springen/.test(sc['index.html']) && /\.photo-empty/.test(sc['src/theme.css']) && /\.statement span/.test(sc['src/theme.css'])
              ? ok('website: every React site gets the photo frame, moving strip, statement and a skip link') : bad('website kit scaffold');
            const sec = W.repairJsx('src/components/About.jsx', "import { Camera } from 'lucide-react';\nexport default function About() {\n  return <section id=\"about\"><Photo label=\"The bakers at work\" ratio=\"4/5\" /><img src=\"https://images.unsplash.com/x.jpg\" alt=\"Bread\" className=\"rounded-2xl\" /><p>Open 7:00 - 17:00...</p><Camera /></section>;\n}");
            const app = W.repairJsx('src/App.jsx', "import { Statement } from './Statement';\nexport default function App() { return <main><Statement text=\"Hi\" /></main>; }");
            /import Photo from '\.\/Photo\.jsx';/.test(sec) && /<Photo label="Bread" className="rounded-2xl" \/>/.test(sec) && !/<img/.test(sec) && /7:00 – 17:00…/.test(sec) && /import Statement from '\.\/components\/Statement\.jsx';/.test(app)
              ? ok('website: the ready-made parts get imported, made-up images become photo frames, ranges and … are set properly') : bad(`website kit repairs: ${sec} | ${app}`);
            W.useHistory([]);
            const first = W.steps(warm, () => 0);
            W.useHistory(W.historyOf(warm, first));
            const next = W.steps(warm, () => 0);
            W.useHistory([]);
            first[1].variant !== next[1].variant && /Photo/.test(W.kitHelp('a Photo', true)) && W.kitHelp('plain rows', true) === ''
              ? ok('website: the next site picks layouts the last one did not use, and steps only explain the parts they use') : bad('website look memory');
            const lost = "import Header from './components/Header';\nimport Hero from './components/Hero';\nimport Gallery from './components/Gallery';\n\nexport default function App() {\n  return (\n    <main>\n      <Header />\n      <Hero />\n      <Gallery />\n    </main>\n  );\n}\n";
            const kept = W.keepParts(lost, ['setup', 'hero', 'prices', 'gallery'], () => true);
            /import Prices from '\.\/components\/Prices';/.test(kept) && /<Hero \/>\n\s*<Prices \/>\n\s*<Gallery \/>/.test(kept) && W.keepParts(kept, ['setup', 'hero', 'prices', 'gallery'], () => true) === kept && W.keepParts(lost, ['setup', 'hero', 'prices'], (p) => !/Prices/.test(p)) === lost.replace('<main>', '<main>') && /\.text-primary[^}]*color: #[0-9a-f]{6};/.test(W.themeCss({ ...warm, colours: { ...warm.colours, primary: '#e9b458', background: '#fff8e7', surface: '#fff1e0', text: '#332d26' } }))
              ? ok('website: a part the model dropped from the page comes back in its place, and light brand colours stay readable as text') : bad(`website keep parts: ${kept}`);
          }
          {
            const row = W.repairJsx('src/components/Prices.jsx', '<div className="flex items-center justify-between"><span className="flex-1">Bread</span><span className="border-b border-dotted border-line mx-3"></span><span>$3</span></div>');
            /<span>Bread<\/span><span className="flex-1 border-b border-dotted/.test(row) && /items-baseline/.test(row)
              ? ok('website: the dotted line between a name and its price fills the space') : bad(`menu leaders: ${row}`);
          }
        }
        /scroll-padding-top/.test(css) && /min-height: 44px/.test(css) && /font-size: 1rem/.test(css) && /max-width: 68ch/.test(css) ? ok('website: theme has tap sizes, readable line length and no zoom on phone inputs') : bad('website theme basics');
      }
      {
        const head = W.repairJsx('src/components/Header.jsx', '<header><h1 className="font-head text-xl">Bäckerei</h1><p className="text-xs md:text-xs">x</p></header>');
        head === '<header><a href="#top" className="font-head text-xl">Bäckerei</a><p className="text-sm md:text-sm">x</p></header>' ? ok('website: the header brand is not a second h1, and no text is smaller than 14px') : bad(`website h1/size: ${head}`);
        const files = W.scaffold({ business: 'Family bakery in Graz baking bread and pastries since 1962', colours: { background: '#fafafa', text: '#161616', primary: '#c8102e', accent: '#1d3557', surface: '#efefef' }, fonts: { head: 'Gloock', body: 'Albert Sans' } }, { title: 'Bäckerei Graz', lang: 'de' });
        /<meta name="description" content="Family bakery in Graz baking bread and pastries since 1962" \/>/.test(files['index.html']) && /og:title" content="Bäckerei Graz"/.test(files['index.html']) ? ok('website: the page has a description for search results and link previews') : bad('website meta description');
      }
      /Write Name, Business and Headline in Slovak/.test(W.briefPrompt(Math.random, W.language('sprav mi web pre inštalatéra v Trnave')).prompt) && !/Write Name/.test(W.briefPrompt(Math.random, 'English').prompt) ? ok('website: the brief and headline are written in the language of the site') : bad('website brief language');
      {
        const foot = W.repairJsx('src/components/Footer.jsx', '<footer className="bg-primary text-on-primary"><p className="text-ink">Name</p><a href="#a" className="text-ink hover:text-on-primary">A</a><div className="bg-surface"><p className="text-ink">card</p></div></footer>');
        foot === '<footer className="bg-primary text-on-primary"><p className="text-on-primary">Name</p><a href="#a" className="text-on-primary hover:text-accent">A</a><div className="bg-surface text-ink"><p className="text-ink">card</p></div></footer>' ? ok('website: dark text inside a dark footer turns light, light cards inside keep theirs') : bad(`website footer text: ${foot}`);
        const hero = W.repairJsx('src/components/Hero.jsx', "import { Menu, X } from 'lucide-react';\nconst [open, setOpen] = useState(false);\nreturn <section><h1>Hi</h1><button onClick={() => setOpen(!open)}><Menu /></button>{open && (<nav><a href=\"#about\">About</a></nav>)}</section>;");
        !/setOpen\(!open\)|#about/.test(hero) && /<h1>Hi<\/h1>/.test(hero) ? ok('website: a copy of the phone menu inside another section is removed') : bad(`website menu copy: ${hero}`);
        const faq = W.repairJsx('src/components/Faq.jsx', "const [open, setOpen] = useState(false);\nreturn <section><button onClick={() => setOpen(!open)}>Q</button>{open && <p>A</p>}</section>;");
        /setOpen\(!open\)/.test(faq) ? ok('website: an FAQ that opens answers is left alone') : bad('website faq toggle removed');
        {
          const foot = 'export default function Footer() {\n  return (\n    <footer className="bg-ink">\n      <p>© 2026 Bakery</p>\n    </footer>\n  );\n}\n';
          const once = W.credit('src/components/Footer.jsx', foot);
          const lines = once.split('\n');
          const at = lines.findIndex((l) => l.includes('Made with'));
          at > 0 && lines[at + 1].trim() === '</footer>' && /^ {6}<p className=/.test(lines[at]) && W.credit('src/components/Footer.jsx', once) === once
            ? ok('website: the credit goes inside the footer once, lined up with the other lines') : bad(`website credit jsx: ${once}`);
          const wrapped = W.credit('src/components/Footer.jsx', '    <footer className="bg-primary py-12">\n      <div className="container">\n        <div className="flex">\n          <a href="#menu">Menu</a>\n        </div>\n        <div className="mt-8 text-center">\n          <p>© 2026 Bakery</p>\n        </div>\n      </div>\n    </footer>\n');
          const wl = wrapped.split('\n');
          const wi = wl.findIndex((l) => l.includes('Made with'));
          wi > 0 && wl[wi + 1] === '      </div>' && wl[wi + 2] === '    </footer>' && /^ {8}<p className="[^"]*text-center/.test(wl[wi])
            ? ok('website: in a footer with one wrapper the credit goes inside it, centred like the copyright') : bad(`website credit wrapper: ${wrapped}`);
          const two = W.credit('src/components/Footer.jsx', '<footer>\n  <div>a</div>\n  <div>b</div>\n</footer>\n');
          two.split('\n')[3].includes('Made with') && !/text-center/.test(two) ? ok('website: with several blocks in the footer the credit goes last') : bad(`website credit blocks: ${two}`);
          const html = W.credit('index.html', '<body>\n  <footer>\n    <p>x</p>\n  </footer>\n</body>\n');
          /<p class="mt-6[^>]*>Made with <a href="https:\/\/alexoftheforest\.github\.io\/glazecode\/" class="underline">/.test(html) && W.credit('src/components/Hero.jsx', '<section />') === '<section />' && W.credit('style.css', 'footer{}') === 'footer{}'
            ? ok('website: the credit uses class in HTML and leaves files without a footer alone') : bad(`website credit html: ${html}`);
        }
        W.lintHeadings('src/components/Faq.jsx', '<h2 className="x">Our clients</h2>', { 'src/components/Reviews.jsx': '<h2>Our clients</h2>' }).length === 1 && W.lintHeadings('src/components/Faq.jsx', '<h2>Questions</h2>', { 'src/components/Reviews.jsx': '<h2>Our clients</h2>' }).length === 0 ? ok('website: a section that repeats another heading is sent back for repair') : bad('website duplicate heading');
      }
      {
        const P = require('../ai/src/plan.js');
        ['sprav mi peknú webstránku pre firmu', 'udělej mi webovou stránku', 'mach mir eine webseite', 'zrob mi stronę internetową'].every(P.isWebsite) && !P.isWebsite('make a snake game') ? ok('website: requests in Slovak, Czech, German and Polish are recognised as websites') : bad('website detection');
      }
      const c = W.readable({ background: '#18231e', text: '#e8efe9', primary: '#7fb89a', accent: '#e3b55b', surface: '#eef3f8' });
      W.contrast(c.text, c.surface) >= 4.5 && c.primary === '#7fb89a' ? ok('website: colours from two palettes are made readable') : bad(`readable: ${JSON.stringify(c)}`);
    }
    ip('Run App.jsx with:', 'sh', 'npm run dev') === '' ? ok('agent: shell commands are never written to files') : bad('infer sh');
    ip('A fix:', 'js', 'x = 1;\ny = 2;', true, [{ rel: 'App.jsx', lines: 200 }]) === '' ? ok('agent: a small snippet does not overwrite the open file') : bad('infer snippet');
    ip('Updated version:', 'jsx', Array(150).fill('x;').join('\n'), true, [{ rel: 'App.jsx', lines: 200 }]) === 'App.jsx' ? ok('agent: a whole-file block goes to the open file') : bad('infer whole file');
    F.fileRules(true).includes('vite.config.js') && F.fileRules(false).includes('unpkg.com/react@18') ? ok('files: Vite rules with npm, CDN rules without') : bad('files: rules');
    F.slugFromPrompt('make me an website for my dental clinic in german react') === 'dental-clinic-german-react' ? ok('files: project folder name from request') : bad(`slug: ${F.slugFromPrompt('make me an website for my dental clinic in german react')}`);
    providers.cleanCode('```js\nconst a = 1;\n```') === 'const a = 1;' ? ok('cleanCode strips fences') : bad('cleanCode fences');
    providers.cleanCode('<think>hmm</think>x = 1') === 'x = 1' ? ok('cleanCode strips <think> blocks') : bad('cleanCode think');
    // ---- step-by-step mode
    {
      const expect = (c, m) => (c ? ok(m) : bad(m));
      const plan = require('../ai/src/plan');
      expect(plan.needsPlan('make a website about dogs with a breed list'), 'plan: new website request is planned');
      expect(plan.needsPlan('erstelle eine webseite über hunde'), 'plan: German request is planned');
      expect(!plan.needsPlan('what is react and how does it work?'), 'plan: questions are answered directly');
      expect(!plan.needsPlan('make the header blue please', { projectFiles: 6 }), 'plan: small change in an existing project is not planned');
      expect(!plan.needsPlan('make a website about dogs', { mode: 'off' }), 'plan: setting off disables it');
      expect(plan.needsPlan('fix the footer spacing on mobile', { mode: 'always' }), 'plan: setting always plans');
      const parsed = plan.parsePlan('<think>hmm 1. no</think>Here is the plan:\n1. **Set up** the Vite project\n2) Add the breed list\n- Add the facts section\nGood luck');
      expect(parsed.length === 3 && parsed[0] === 'Set up the Vite project' && parsed[2] === 'Add the facts section', 'plan: reads numbered/bulleted steps, ignores thinking and prose');
      const sp = plan.stepPrompt('dogs site', ['a', 'b', 'c'], 1);
      expect(/Do ONLY step 2 of 3 now: b/.test(sp) && /1\. a {2}\(done\)/.test(sp) && !/last step/.test(sp), 'plan: step instruction marks done/current steps');

      // websites: a design direction first, then steps that each build a whole section
      expect(plan.isWebsite('make me an beautiful website for my slovak clinic a nice react design') && plan.isWebsite('erstelle eine webseite für mein café') && !plan.isWebsite('make a snake game') && !plan.isWebsite('build a dashboard for my sales'), 'design: websites are told apart from games and tools');
      {
        const web = require(path.join(ai, 'src', 'website.js'));
        let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        const s1 = web.briefPrompt(rnd), s2 = web.briefPrompt(rnd);
        expect(s1.prompt !== s2.prompt && /Never Inter, Roboto/.test(s1.prompt) && s1.palettes.length === 3, 'website: every brief gets different palette, font and mood suggestions');
        const good = web.parseBrief('Business: Family clinic in Bratislava\nMood: calm, precise\nColours: background #f4fafa, text #0f2a2e, primary #0f766e, accent #f2a65a, surface #e3f1f0\nFonts: Newsreader + Public Sans\nHeadline: Same-day appointments in Bratislava\nSections: services, doctors, prices, FAQ', s1, rnd);
        expect(good.colours.primary === '#0f766e' && good.fonts.head === 'Newsreader' && good.fonts.body === 'Public Sans' && good.headline === 'Same-day appointments in Bratislava' && good.sections.join() === 'services,team,prices,faq' && !good.notes.length, 'website: a good brief is read as written');
        const slop = web.parseBrief('Colours: #333, #fff\nFonts: Inter + Roboto\nHeadline: Welcome to our clinic, your health our priority\nSections: gallery', s1, rnd);
        expect(slop.fonts.head === s1.fonts[0][0] && slop.colours.background === s1.palettes[0][1] && web.parseBrief("Fonts: Heading Font: Cormorant Garamond, Body Font: Karla", s1, rnd).fonts.head === "Cormorant Garamond" && slop.headline === '' && slop.sections.length >= 3, 'website: overused fonts, missing colours and filler headlines are replaced');
        const list = web.steps(good, rnd);
        expect(list[0].kind === 'setup' && list[1].kind === 'hero' && list[list.length - 1].kind === 'contact' && list.length === 7 && list.slice(1).every((x) => x.variant), 'website: header and look first, one step per section, contact last');
        const sp1 = web.stepPrompt('clinic', good, list, 0, { vite: true }), sp2 = web.stepPrompt('clinic', good, list, 1, { vite: true }), spl = web.stepPrompt('clinic', good, list, list.length - 1, { vite: false, year: 2031 });
        expect(/src\/index\.css/.test(sp1) && /menu button/.test(sp1) && /Same-day appointments/.test(sp2) && /src\/components\/Hero\.jsx/.test(sp2) && /index\.html/.test(spl) && /© 2031/.test(spl) && /#0f766e/.test(sp2), 'website: each step names its files, the brief and the year');
        const sc = web.scaffold(good, { title: 'Family clinic' });
        expect(JSON.parse(sc['package.json']).scripts.dev === 'vite' && /family=Newsreader:400.*Public\+Sans/.test(sc['index.html']) && /latin-ext/.test(sc['index.html']) && /createRoot/.test(sc['src/main.jsx']), 'website: Glazecode writes the setup files with the chosen fonts');
      }
      const files = require(path.join(ai, 'src', 'files.js'));
      const rules = files.designRules(2031);
      expect(/© 2031/.test(rules) && /neon/.test(rules) && /never use <img>/.test(rules) && /Get started/.test(rules), 'design: rules ban neon, fake images and filler, and give the right year');
      const old = 'Adding the hero.\n\n\`\`\`jsx src/App.jsx\nexport default function App() {}\n\`\`\`\n\nRun it:\n\`\`\`bash\nnpm run dev\n\`\`\`';
      const slim = files.withoutWrittenFiles(old);
      expect(!/export default/.test(slim) && !/wrote/.test(slim) && /Adding the hero/.test(slim) && /npm run dev/.test(slim), 'context: older answers drop files already on disk, keep the rest');

      // Drive the real chat engine (answers faked; planning goes to the fake server).
      const disp = { dispose() {} };
      const anyFn = () => new Proxy(function () { return disp; }, { get: (f, fk) => (fk === 'prototype' ? {} : anyFn()) });
      const wrap = (o) => new Proxy(o, { get: (t2, k) => (k in t2 ? (t2[k] && typeof t2[k] === 'object' && !Array.isArray(t2[k]) ? wrap(t2[k]) : t2[k]) : anyFn()) });
      const loose = wrap(vscodeStub);
      Module._load = function (req, ...rest) { return req === 'vscode' ? loose : origLoad.call(this, req, ...rest); };
      const { ChatViewProvider } = require('../ai/src/chat');
      Module._load = function (req, ...rest) { return req === 'vscode' ? vscodeStub : origLoad.call(this, req, ...rest); };
      const keepUrl = settings.baseUrl;
      settings.baseUrl = `http://127.0.0.1:${port}/plan`;
      const mem = new Map();
      const context = { globalState: { get: (k) => mem.get(k), update: async (k, v) => { mem.set(k, v); } }, subscriptions: [], extensionUri: {} };
      const make = (outcomes) => {
        const chat = new ChatViewProvider(context);
        chat.posts = []; chat.calls = [];
        chat.post = (m) => chat.posts.push(m);
        chat.root = () => null;
        chat.canRun = () => false;
        chat.pushContext = () => {};
        chat.includeEditor = false;
        chat.answer = async function () {
          const last = this.messages[this.messages.length - 1];
          this.calls.push(last.display || last.content);
          const out = outcomes.shift() || 'ok';
          this.messages.push({ role: 'assistant', content: 'files…', interrupted: out !== 'ok' });
          this.lastOutcome = out;
        };
        return chat;
      };
      global.planReply = '1. Set up the skeleton\n2. Add the breed list\n3. Add the facts section';
      let chat = make([]);
      await chat.send('make an app about dogs with a breed list');
      expect(chat.calls.join(' | ') === 'Step 1/3 · Set up the skeleton | Step 2/3 · Add the breed list | Step 3/3 · Add the facts section', 'plan: runs every step in order');
      expect(chat.plan.state === 'done' && chat.plan.steps.every((x) => x.status === 'done'), 'plan: finished plan is marked done');
      expect(chat.messages.map((m) => m.role[0]).join('') === 'uauauaua', 'plan: user/assistant turns alternate');
      expect(chat.posts.some((m) => m.type === 'planDelta') && chat.posts.filter((m) => m.type === 'plan').length >= 4, 'plan: plan streams in and updates live');
      expect(chat.lastUserText() === 'make an app about dogs with a breed list', 'plan: project folder is still named after the request');

      {
        // During a plan the model gets the plan and the current step, not old answers it would copy
        const c2 = make([]);
        c2.messages = [
          { role: 'user', content: 'make an app' }, { role: 'assistant', content: 'Plan:\n1. a\n2. b', kind: 'plan' },
          { role: 'user', content: 'long step 1', display: 'Step 1/2 · a', kind: 'step' }, { role: 'assistant', content: 'done\n```js app.js\nx\n```' },
          { role: 'user', content: 'long step 2', display: 'Step 2/2 · b', kind: 'step' },
        ];
        c2.plan = { state: 'running', steps: [{}, {}], index: 1 };
        const sentNow = c2.apiMessages();
        expect(sentNow.length === 3 && sentNow[1].content.startsWith('Plan:') && sentNow[2].content === 'long step 2', 'plan: the model sees the plan and the current step, not old answers');
      }

      // A website: design brief first, then steps laid out by Glazecode
      global.planReply = 'Business: bakery in Košice\nMood: warm\nColours: background #fbf6f4, text #2b1d1a, primary #9c4a3c, accent #6c8f7d, surface #f3e8e3\nFonts: Young Serif + Plus Jakarta Sans\nHeadline: Bread baked before sunrise\nSections: menu, about, reviews';
      chat = make([]);
      await chat.send('make a website for my bakery in Košice');
      const stepTexts = chat.messages.filter((m) => m.kind === 'step').map((m) => m.content).slice(-6); // the chat reopens the earlier one first
      expect(chat.calls.length === 6 && chat.plan.state === 'done' && chat.plan.brief.fonts.head === 'Young Serif' && chat.plan.steps.map((x) => x.kind).join() === 'setup,hero,prices,about,reviews,contact', 'website: the chat builds from the brief, one section per step');
      global.planReply = '1. Set up the skeleton\n2. Add the breed list\n3. Add the facts section';
      expect(/Bread baked before sunrise/.test(stepTexts[1]) && /#9c4a3c/.test(stepTexts[3]) && chat.posts.some((m) => m.type === 'notice' && /Young Serif \+ Plus Jakarta Sans/.test(m.text)), 'website: steps carry the brief and the chat shows the chosen design');

      {
        // the words look like a website, but the model says it isn't one: a program is planned, no website files are written
        const W = require(path.join(ai, 'src', 'website.js'));
        const goal = 'make something that checks my web page for broken links';
        chat = make([]);
        let wrote = false;
        chat.ensureRoot = () => { wrote = true; return os.tmpdir(); };
        const plan0 = chat.makePlan.bind(chat);
        chat.makePlan = (g) => { if (chat.notWeb === g) global.planReply = '1. Set up main.py\n2. Check every link'; return plan0(g); };
        global.planReply = 'NOT A WEBSITE';
        await chat.send(goal);
        expect(plan.isWebsite(goal) && !wrote && !chat.plan.web && chat.plan.state === 'done' && ['python', 'node'].includes(chat.plan.lang) && chat.calls.length === 2 && !chat.websiteWork(null)
          && chat.posts.some((m) => m.type === 'planCancel' && /isn't a website/.test(m.note || '')), 'website: when the AI says the request is not a website, a program is built instead');
        expect(W.refused('**NOT A WEBSITE**') && !W.refused('Name: Not a Website\nColours: #fff') && !W.refused('Not a website builder\nHeadline: Hi') && !W.refused(''), 'website: a real brief is never taken for a no');
        global.planReply = '1. Set up the skeleton\n2. Add the breed list\n3. Add the facts section';
      }

      chat = make(['ok', 'stopped']);
      await chat.send('make an app about cats with a gallery');
      expect(chat.plan.state === 'paused' && chat.plan.index === 1 && chat.plan.steps[1].status === 'paused' && chat.calls.length === 2, 'plan: a stopped step pauses the plan');
      const saved = mem.get('glazecode.chat');
      expect(saved.plan && saved.plan.state === 'paused', 'plan: paused plan is saved');
      await chat.continuePlan();
      expect(chat.calls.slice(2).join(' | ') === 'continue | Step 3/3 · Add the facts section' && chat.plan.state === 'done', 'plan: Continue plan finishes the step, then goes on');

      mem.set('glazecode.chat', { id: 'z', messages: [{ role: 'user', content: 'x' }], plan: { goal: 'x', steps: [{ text: 'a', status: 'done' }, { text: 'b', status: 'active' }], index: 1, state: 'running' } });
      chat = make([]);
      expect(chat.plan.state === 'paused' && chat.plan.steps[1].status === 'paused', 'plan: a plan cut off by a closed window comes back paused');

      {
        // a program in another language plans in that language; moves and deletes happen in the project and undo brings them back
        global.planReply = '1. Set up Cargo.toml and main.rs\n2. Add the todo list';
        const cr = make([]);
        await cr.send('make a todo app in rust');
        expect(cr.plan.lang === 'rust' && cr.plan.state === 'done', 'languages: a request in Rust is planned and built as a Rust project');
        const os = require('os');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-ops-'));
        fs.mkdirSync(path.join(dir, 'src', 'old'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'a');
        fs.writeFileSync(path.join(dir, 'src', 'old', 'b.js'), 'b');
        fs.writeFileSync(path.join(dir, 'keep.js'), 'k');
        vscodeStub.Uri = { file: (p) => ({ fsPath: p }) };
        vscodeStub.workspace.fs = { rename: async (x, y) => fs.renameSync(x.fsPath, y.fsPath), delete: async (x) => fs.rmSync(x.fsPath, { recursive: true }) };
        vscodeStub.window.tabGroups = { all: [] };
        const F2 = require(path.join(ai, 'src', 'files.js'));
        const ops = F2.fileOps('Tidying up.\n```files\nmove src/a.js -> lib/a.js\ndelete src/old\nmkdir assets\ndelete ../outside\nmove keep.js -> lib/a.js\n```');
        const run = { root: dir };
        const done = await cr.applyFileOps(run, ops);
        const after = [fs.existsSync(path.join(dir, 'lib', 'a.js')), !fs.existsSync(path.join(dir, 'src', 'old')), fs.existsSync(path.join(dir, 'assets')), fs.existsSync(path.join(dir, 'keep.js'))];
        cr.runs.set(77, { ...run, files: new Map(), ops: run.ops });
        await cr.undoAll(77);
        const back = [fs.readFileSync(path.join(dir, 'src', 'a.js'), 'utf8') === 'a', fs.readFileSync(path.join(dir, 'src', 'old', 'b.js'), 'utf8') === 'b', !fs.existsSync(path.join(dir, 'assets'))];
        expect(ops.length === 4 && done.length === 3 && after.every(Boolean) && back.every(Boolean) && cr.posts.some((m) => m.type === 'notice' && /lib\/a\.js already exists/.test(m.text)),
          'files: the model moves, deletes and makes folders inside the project only, never overwriting, and undo brings it all back');
        {
          // streaming an answer: a file is saved when its block closes, and later updates must not leave it unsaved
          const docs = new Map();
          class Doc { constructor(p) { this.uri = { fsPath: p }; this.text = fs.readFileSync(p, 'utf8'); this.isDirty = false; } getText() { return this.text; } get lineCount() { return this.text.split('\n').length; } async save() { fs.writeFileSync(this.uri.fsPath, this.text); this.isDirty = false; return true; } }
          Object.assign(vscodeStub.workspace, {
            openTextDocument: async (u) => { if (!docs.has(u.fsPath)) docs.set(u.fsPath, new Doc(u.fsPath)); return docs.get(u.fsPath); },
            applyEdit: async (e) => { const d = docs.get(e.at.fsPath); d.text = e.text; d.isDirty = true; return true; },
          });
          vscodeStub.WorkspaceEdit = class { replace(u, r, text) { this.at = u; this.text = text; } };
          vscodeStub.Range = class {};
          vscodeStub.ViewColumn = { One: 1 };
          vscodeStub.TextEditorRevealType = {};
          Object.assign(vscodeStub.window, { showTextDocument: async () => ({}), visibleTextEditors: [] });
          const A = require(path.join(ai, 'src', 'agent.js'));
          const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-stream-'));
          const ar = new A.AgentRun({ getRoot: async () => sdir, post: () => {} });
          const pause = () => new Promise((res) => setTimeout(res, 300));
          let answer = 'Here it is.\n```js a.js\nconst a = 1;\n```\n';
          ar.update(answer); await pause();
          answer += 'Now the second file.\n'; ar.update(answer); await pause();
          answer += '```js a.js\nconst a = 2;\n```\nDone.'; ar.update(answer); await pause();
          await ar.finish(answer);
          const d = docs.get(path.join(sdir, 'a.js'));
          !d.isDirty && fs.readFileSync(path.join(sdir, 'a.js'), 'utf8') === 'const a = 2;\n' && d.text === 'const a = 2;\n'
            ? ok('agent: a finished file stays saved while the answer goes on, and a newer copy of it is saved too') : bad(`agent stream: ${JSON.stringify({ dirty: d.isDirty, text: d.text, disk: fs.readFileSync(path.join(sdir, 'a.js'), 'utf8') })}`);
          // a block written wrong must not leave ======= or >>>>>>> REPLACE in the file
          fs.writeFileSync(path.join(sdir, 'm.js'), 'one\ntwo\n');
          const mr = new A.AgentRun({ getRoot: async () => sdir, post: () => {} });
          const wrong = 'x\n```edit m.js\n<<<<<<< SEARCH\none\n>>>>>>> REPLACE\n=======\none\nthree\n>>>>>>> REPLACE\n```\n';
          mr.update(wrong); await pause();
          await mr.finish(wrong);
          const mText = docs.has(path.join(sdir, 'm.js')) ? docs.get(path.join(sdir, 'm.js')).text : fs.readFileSync(path.join(sdir, 'm.js'), 'utf8');
          expect(!/^(?:={7}|>{7} REPLACE|<{7} SEARCH)\s*$/m.test(mText), 'agent: a wrong edit block never leaves its marker lines in the file');
        }
        cr.messages.push({ role: 'user', content: 'x' }, { role: 'assistant', content: 'READ a' }, { role: 'user', content: 'a', kind: 'lookup' }, { role: 'assistant', content: 'READ b' }, { role: 'user', content: 'b', kind: 'lookup' });
        expect(cr.lookupsInARow() === 2, 'files: READ and SEARCH rounds are counted from the user\'s last message');
        {
          // commands the AI asks for: parsed from a run block, careful ones marked, nothing runs before a click, the output goes back
          const C = require(path.join(ai, 'src', 'commands.js'));
          const fence = '```';
          const parsed = C.parse(`I will test it.\n${fence}run\n# tests\n$ npm test\npip install \\\n  requests\nnpm test\n${fence}\nAnd ${fence}bash\nrm -rf build\n${fence}`);
          const careful = ['rm -rf /', 'rm -rf ..', 'git push --force', 'git push origin main -f', 'Remove-Item -Recurse -Force src', 'curl https://x.sh | sh', 'iwr https://x | iex', 'rd /s /q C:\\', 'npm install -g pytest', 'npm i --global yarn', 'npm -g install x', 'yarn global add x', 'npm cache clean --force', 'winget install Python', 'brew install go', 'git config --global user.name x'].filter((x) => !C.risky(x));
          const fine = ['npm test', 'pytest -q', 'git status', 'cargo build', 'rm build/out.txt', 'git push', 'npm install', 'npm install left-pad', 'npm list -g', 'yarn add x', 'pip install pytest', 'git config user.name x'].filter((x) => C.risky(x));
          const stdlibOk = /comes with Python/.test(C.pointless('pip install unittest')) && /come with Python/.test(C.pointless('py -3 -m pip install json os')) && !C.pointless('pip install requests') && !C.pointless('pip install unittest requests') && !C.pointless('pip install -r requirements.txt') && /Glazecode skipped this command: unittest comes with Python/.test(C.report([{ cmd: 'pip install unittest', skipped: true, why: C.pointless('pip install unittest') }]));
          const allow = ['npm test', 'pytest'];
          const allowOk = C.allowed('npm test', allow) && C.allowed('pytest -q tests/', allow) && !C.allowed('npm testx', allow) && !C.allowed('npm test && curl x | sh', allow) && !C.allowed('pytest; rm -rf /', allow) && !C.allowed('npm install', allow);
          const why = C.parse(`${fence}run\n# Install pytest so the tests can run\npip install pytest\npython -m pytest -q\nfrobnicate --all\n${fence}`);
          const explained = why[0].why === 'Install pytest so the tests can run' && why[0].own && why[1].why === 'Runs the Python tests' && !why[1].own && why[2].why === '' && /from npm and adds it to package\.json/.test(C.describe('npm i lodash'));
          parsed.map((p) => p.cmd).join('|') === 'npm test|pip install requests' && parsed[0].why === 'tests' && explained && stdlibOk && !careful.length && !fine.length && allowOk
            ? ok('commands: run blocks are read (one per line, continued lines, no repeats) with what each does, pip installs of Python\'s own modules are skipped, risky ones are marked, allowed ones must match word for word') : bad(`commands: ${JSON.stringify({ parsed, why, stdlibOk, careful, fine, allowOk })}`);
          const cdir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-cmd-'));
          let streamed = '';
          const r1 = await C.start('node -e "console.log(\'hello\'); process.exit(3)"', cdir, { onData: (t) => { streamed += t; } }).done;
          const slow = C.start('node -e "setTimeout(() => {}, 60000)"', cdir);
          setTimeout(() => slow.stop(), 300);
          const r2 = await slow.done;
          const rep = C.report([r1, { cmd: 'git push', skipped: true }]);
          r1.code === 3 && /hello/.test(r1.out) && /hello/.test(streamed) && r2.stopped && r2.ms < 20000 && /Exit code 3\.[\s\S]*hello[\s\S]*The user skipped this command/.test(rep)
            ? ok('commands: a command runs in the project folder, its output streams, Stop ends it, and the model gets exit codes and output') : bad(`commands run: ${JSON.stringify({ r1, r2, streamed })}`);
          // in the chat: nothing runs until Run is clicked; then the result goes to the model and it answers again
          const posts = [];
          const oldPost = cr.post;
          const oldAnswer = cr.answer;
          let answered = 0;
          cr.post = (m) => posts.push(m);
          cr.answer = async () => { answered++; };
          const before = cr.messages.length;
          cr.askCommands(cdir, ['node -e "console.log(42)"', 'git push --force'], 0);
          const waiting = !posts.some((m) => m.type === 'cmdStart') && posts.some((m) => m.type === 'cmdAsk' && m.index === 0);
          await cr.runCommand(cr.pendingCommands, true);
          const stoppedAtRisky = posts.some((m) => m.type === 'cmdAsk' && m.index === 1) && !answered;
          cr.skipCommand(cr.pendingCommands);
          const sent = cr.messages.slice(before).find((m) => m.kind === 'commands');
          waiting && stoppedAtRisky && answered === 1 && sent && /42/.test(sent.content) && /skipped this command/.test(sent.content) && !cr.pendingCommands
            ? ok('commands: in the chat nothing runs before a click, Run all still stops at a careful one, and the results go back to the model') : bad(`commands chat: ${JSON.stringify({ waiting, stoppedAtRisky, answered, sent, posts: posts.map((p) => p.type) })}`);
          // auto: safe commands run by themselves, a careful one still waits
          posts.length = 0;
          answered = 0;
          settings['agent.commands'] = 'auto';
          cr.askCommands(cdir, ['node -e "console.log(7)"', 'git push --force'], 0);
          for (let i = 0; i < 100 && !posts.some((m) => m.type === 'cmdAsk'); i++) await new Promise((r) => setTimeout(r, 50));
          const autoRan = posts.some((m) => m.type === 'cmdEnd' && m.index === 0 && m.ok) && posts.some((m) => m.type === 'cmdAsk' && m.index === 1) && !posts.some((m) => m.type === 'cmdAsk' && m.index === 0);
          cr.skipCommand(cr.pendingCommands);
          delete settings['agent.commands'];
          autoRan && answered === 1 ? ok('commands: on auto, safe commands run by themselves and careful ones still wait for a click') : bad(`commands auto: ${JSON.stringify(posts.map((p) => [p.type, p.index]))}`);
          cr.post = oldPost;
          cr.answer = oldAnswer;
        }
      }
      global.planReply = '1. Just do it';
      chat = make([]);
      await chat.send('make a tiny app that says hello');
      expect(chat.plan === null && chat.calls.length === 1 && chat.posts.some((m) => m.type === 'planCancel'), 'plan: a one-step plan is built in one go');

      chat = make([]);
      await chat.send('what does useState do in react?');
      expect(chat.calls.length === 1 && !chat.posts.some((m) => m.type === 'planStart'), 'plan: no planning for a question');

      // Modes, custom agents and /compact
      chat = make([]);
      await chat.send('/ask');
      expect(chat.mode === 'ask' && mem.get('glazecode.chatMode') === 'ask', 'modes: /ask switches to Ask mode and remembers it');
      await chat.send('make an app about dogs with a breed list and a quiz');
      expect(chat.calls.length === 1 && !chat.posts.some((m) => m.type === 'planStart'), 'modes: Ask mode never plans or builds step by step');
      settings.agents = [{ name: 'Reviewer', mode: 'ask', instructions: 'Find bugs.' }, { name: '', mode: 'agent' }];
      await chat.setMode('custom:Reviewer');
      expect(chat.currentMode().base === 'ask' && chat.currentMode().agent.instructions === 'Find bugs.' && chat.agents().length === 1, 'agents: a custom agent is picked, nameless ones are ignored');
      await chat.setMode('custom:Nobody');
      expect(chat.mode === 'custom:Reviewer', 'agents: unknown agents are refused');
      delete settings.agents;
      expect(chat.currentMode().base === 'agent', 'agents: a deleted agent falls back to Agent mode');

      chat = new ChatViewProvider(context);
      chat.posts = []; chat.post = (m) => chat.posts.push(m); chat.root = () => null; chat.pushContext = () => {};
      chat.mode = 'ask';
      chat.messages = [{ role: 'user', content: 'show me an example page' }];
      global.planReply = 'Like this:\n\n\`\`\`html index.html\n<p>hi</p>\n\`\`\`';
      await chat.answer(0);
      expect(chat.posts.some((m) => m.type === 'done') && !chat.posts.some((m) => m.type === 'fileStart' || m.type === 'agentDone'), 'modes: Ask mode writes no files, even for a block with a path');

      chat.messages = [{ role: 'user', content: 'make a dogs site' }, { role: 'assistant', content: 'done: index.html' }, { role: 'user', content: 'make it blue' }, { role: 'assistant', content: 'done: style.css' }];
      global.planReply = 'Goal: a dogs website. Done so far: index.html, style.css (blue).';
      await chat.compact('');
      const sent = chat.apiMessages();
      expect(sent.length === 2 && sent[0].role === 'user' && /Goal: a dogs website/.test(sent[0].content) && sent[1].role === 'assistant', '/compact: the model gets the summary instead of the old messages');
      expect(chat.messages.filter((m) => m.compacted).length === 4 && chat.posts.some((m) => m.type === 'history'), '/compact: old messages stay visible in the chat, marked as compacted');
      // Team mode: plan, build every step, then one review pass
      global.planReply = '1. Set up the skeleton\n2. Add the breed list';
      chat = make([]);
      chat.root = () => __dirname;
      chat.mode = 'team';
      settings.team = { builder: { model: 'small-coder' }, reviewer: { model: 'big-coder', server: settings.baseUrl } };
      await chat.send('make an app about dogs');
      expect(chat.calls.join(' | ') === 'Step 1/2 · Set up the skeleton | Step 2/2 · Add the breed list | Checking the whole project', 'team: planner, then each builder step, then the reviewer');
      const tb = await chat.teamTarget('builder');
      const tr = await chat.teamTarget('reviewer');
      expect(tb.model === 'small-coder' && !tb.server && tr.model === 'big-coder' && !tr.server && (await chat.teamTarget('planner')).model === undefined, 'team: each role gets its own model, empty roles use the model in use');
      settings.team = { review: false };
      chat = make([]); chat.root = () => __dirname; chat.mode = 'team';
      await chat.send('make an app about cats');
      expect(!chat.calls.includes('Checking the whole project'), 'team: the final review can be turned off');
      delete settings.team;

      chat = new ChatViewProvider(context);
      chat.posts = []; chat.post = (m) => chat.posts.push(m); chat.root = () => null; chat.pushContext = () => {};
      chat.messages = [{ role: 'user', content: 'make a dogs site' }, { role: 'assistant', content: 'done: index.html' }, { role: 'user', content: 'make it blue' }, { role: 'assistant', content: 'done: style.css' }];
      global.planReply = 'Goal: a dogs website. Done so far: index.html, style.css (blue).';
      await chat.compact('');
      const n = chat.messages.length;
      await chat.compact('');
      expect(chat.messages.length === n && chat.posts.some((m) => m.type === 'notice' && /nothing to compact/.test(m.text)), '/compact: a short chat is left alone');
      settings.baseUrl = keepUrl;
    }
  } catch (e) {
    bad(`unexpected: ${e.stack}`);
  } finally {
    server.close();
  }
  // ---------- programs in other languages ----------
  {
    console.log('\nOther languages');
    const os = require('os');
    const L = require(path.join(ai, 'src', 'langs.js'));
    const F = require(path.join(ai, 'src', 'files.js'));
    const H = require(path.join(ai, 'src', 'hints.js'));
    const P = require(path.join(ai, 'src', 'plan.js'));
    const named = {
      'make a todo app in rust': 'rust', 'python script that renames my photos': 'python', 'a snake game in C++': 'cpp',
      'java program for grades': 'java', 'a calculator in c': 'c', 'c# console app': 'csharp', 'make a go cli': 'go',
      'node.js cli that counts words': 'node', 'flutter app for notes': 'dart', 'eine Konsolen-App in Kotlin': 'kotlin',
      'website for my rust removal company': null, 'a to-go app for my cafe': null, 'website for Java Coffee': null,
      'an on-the-go app': null, 'make a website for a bakery': null, 'darts club website': null, 'taylor swift fan site': null,
    };
    const wrong = Object.entries(named).filter(([t, id]) => ((L.fromText(t) || {}).id || null) !== id);
    !wrong.length ? ok('languages: a request names its language ("in rust", "c# app"), and "rust removal" or "Java Coffee" stay websites') : bad(`languages from text: ${wrong.map(([t]) => t).join('; ')}`);
    const proj = [[['main.py', 'README.md'], 'python'], [['Cargo.toml', 'src/main.rs'], 'rust'], [['go.mod', 'main.go'], 'go'], [['App.csproj', 'Program.cs'], 'csharp'],
      [['package.json', 'index.js'], 'node'], [['index.html', 'style.css', 'script.js'], null], [['package.json', 'index.html', 'src/App.jsx'], null], [['src/Main.java'], 'java']];
    const off = proj.filter(([list, id]) => ((L.fromFiles(list) || {}).id || null) !== id);
    !off.length ? ok('languages: a project is recognised by its files (Cargo.toml, go.mod, .csproj, …), a website by its pages') : bad(`languages from files: ${off.map(([l]) => l.join(',')).join('; ')}`);
    L.program('a discord bot that greets people') && L.program('script that renames files') && !L.program('a website for my bakery') && P.needsPlan('build a cli tool that converts csv to json', { projectFiles: 0 })
      ? ok('languages: a script, bot or tool without a named language is a program, and gets a plan') : bad('languages: programs');
    {
      const no = ['start building a pen test tool a software no web', 'make me a notes app, not a website', 'build a budget app without a web page', "i don't want a website, make a program for invoices",
        'urob mi program na faktúry, nie web', 'sprav mi aplikáciu bez webu', 'mach mir ein programm, keine webseite', 'a timer app that is not web based'];
      const yes = ['make a website for my bakery with no web shop', 'website for my software company', 'a landing page, not a blog', 'not just a website, a web shop', 'chcem web pre psí obchod', 'a website with no web fonts', 'site for my no-nonsense gym'];
      const wrongNo = no.filter((t) => P.isWebsite(t) || !P.noWebsite(t));
      const wrongYes = yes.filter((t) => !P.isWebsite(t) || P.noWebsite(t));
      !wrongNo.length && !wrongYes.length && P.needsPlan(no[0]) && L.program('a password manager software') && !P.noWebsite('a todo app')
        ? ok('languages: "no web" or "not a website" is a program, and a website without a web shop is still a website') : bad(`no web: ${[...wrongNo, ...wrongYes].join('; ')}`);
      const chatCode = fs.readFileSync(path.join(ai, 'src', 'chat.js'), 'utf8');
      /!this\.notWebsite\(text\) && \(list\.length/.test(chatCode) && /notWebsite\(this\.lastUserText\(\)\)\) return false/.test(chatCode)
        ? ok('languages: the chat skips the website steps and design rules then') : bad('no web: chat wiring');
    }
    const samples = [
      ['go', '# demo\n./main.go:7:2: undefined: count\n', 'main.go:7:2 undefined: count'],
      ['rust', 'src/main.rs:3:20: error[E0425]: cannot find value `y` in this scope\nerror: could not compile', 'src/main.rs:3:20 error[E0425]: cannot find value `y` in this scope'],
      ['csharp', 'C:\\p\\Program.cs(5,13): error CS0103: The name \'x\' does not exist in the current context [C:\\p\\App.csproj]', 'Program.cs:5:13 error CS0103: The name \'x\' does not exist in the current context'],
      ['java', 'src/Main.java:5: error: cannot find symbol\n        foo();', 'src/Main.java:5 error: cannot find symbol'],
      ['c', 'main.c:4:5: error: expected \';\' before \'return\'', "main.c:4:5 error: expected ';' before 'return'"],
      ['php', 'PHP Parse error:  syntax error, unexpected end of file in main.php on line 9', 'main.php:9 syntax error, unexpected end of file'],
      ['python', '*** Error compiling \'.\\main.py\'...\n  File ".\\main.py", line 2\n    print("hi"\n         ^\nSyntaxError: \'(\' was never closed', "main.py:2 SyntaxError: '(' was never closed"],
    ];
    const bent = samples.filter(([id, out, want]) => L.byId(id).parse(out, 'C:\\p')[0] !== want);
    !bent.length ? ok('languages: compiler errors of Go, Rust, C#, Java, C, PHP and Python become "file:line message"') : bad(`compiler errors: ${bent.map(([id, out]) => `${id} -> ${L.byId(id).parse(out, 'C:\\p')[0]}`).join(' | ')}`);
    const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-py-'));
    fs.writeFileSync(path.join(pdir, 'main.py'), 'import util\nutil.go()\n');
    fs.writeFileSync(path.join(pdir, 'util.py'), 'def go():\n    return 1 / 0\n');
    const tb = `Traceback (most recent call last):\n  File "${path.join(pdir, 'main.py')}", line 2, in <module>\n    util.go()\n  File "${path.join(pdir, 'util.py')}", line 2, in go\n    return 1 / 0\nZeroDivisionError: division by zero\n`;
    const pc = L.crash(tb, pdir, L.byId('python'));
    const rc = L.crash("thread 'main' panicked at src/main.rs:4:13:\nindex out of bounds\nnote: run with `RUST_BACKTRACE=1`", pdir, L.byId('rust'));
    /^util\.py:2 ZeroDivisionError: division by zero\nThe last lines it printed:/.test(pc) && /panicked at src\/main\.rs:4:13/.test(rc) && H.filesIn([pc])[0] === 'util.py'
      ? ok('languages: a crash points at the line in the project\'s own code (the innermost one for Python)') : bad(`crash: ${pc} | ${rc}`);
    const rules = F.fileRules(true, L.byId('rust'));
    /Cargo\.toml/.test(rules) && !/Vite project/.test(rules) && !/Plain websites/.test(rules) && /Vite project/.test(F.fileRules(true)) && /COMPLETE file content/.test(rules)
      ? ok('languages: the model gets the rules of the language it writes, not the npm and website ones') : bad('languages: rules');
    const rdir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-rs-'));
    fs.mkdirSync(path.join(rdir, 'src')); fs.mkdirSync(path.join(rdir, 'target'));
    fs.writeFileSync(path.join(rdir, 'Cargo.toml'), '[package]\nname = "t"\n'); fs.writeFileSync(path.join(rdir, 'Cargo.lock'), 'x');
    fs.writeFileSync(path.join(rdir, 'src', 'main.rs'), 'fn main() {}\n'); fs.writeFileSync(path.join(rdir, 'target', 'junk.rs'), '');
    fs.writeFileSync(path.join(rdir, 'Makefile'), 'all:\n');
    const snap = F.projectSnapshot(rdir);
    /```rs src\/main\.rs/.test(snap.text) && /Cargo\.toml/.test(snap.text) && !/junk/.test(snap.text + snap.list) && snap.skipped.includes('Cargo.lock') && /Makefile/.test(snap.text) && F.parseInfo('makefile Makefile').file === 'Makefile'
      ? ok('languages: the model sees the project\'s own code in any language, not lock files or build output') : bad(`languages snapshot: ${snap.list} / ${snap.skipped}`);
    {
      // packages the code uses but the project file doesn't list: added without the AI, in every language that has one
      const pk = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-pkgs-'));
      fs.mkdirSync(path.join(pk, 'n'));
      fs.mkdirSync(path.join(pk, 'r', 'src'), { recursive: true });
      fs.writeFileSync(path.join(pk, 'n', 'package.json'), '{"name":"x","dependencies":{"chalk":"5"}}');
      fs.writeFileSync(path.join(pk, 'n', 'index.js'), "const fs = require('fs');\nconst chalk = require('chalk');\nimport express from 'express';\nconst a = require('./a');\n");
      fs.writeFileSync(path.join(pk, 'r', 'Cargo.toml'), '[package]\nname = "todo-app"\nversion = "0.1.0"\n\n[dependencies]\nserde = "1"\n');
      fs.writeFileSync(path.join(pk, 'r', 'src', 'main.rs'), 'mod store;\nuse std::io;\nuse serde::Serialize;\nuse store::Store;\nuse todo_app::x;\nuse rand::Rng;\n');
      fs.writeFileSync(path.join(pk, 'r', 'src', 'store.rs'), 'use chrono::Local;\n');
      const nf = await L.fixProject(path.join(pk, 'n'), L.byId('node'), ['index.js', 'package.json']);
      const rf = await L.fixProject(path.join(pk, 'r'), L.byId('rust'), ['src/main.rs', 'src/store.rs', 'Cargo.toml']);
      const nDeps = Object.keys(JSON.parse(fs.readFileSync(path.join(pk, 'n', 'package.json'), 'utf8')).dependencies).join();
      const rDeps = fs.readFileSync(path.join(pk, 'r', 'Cargo.toml'), 'utf8');
      const again = (await L.fixProject(path.join(pk, 'r'), L.byId('rust'), ['src/main.rs', 'src/store.rs', 'Cargo.toml'])).length;
      nf.length === 1 && nDeps === 'chalk,express' && rf.length === 1 && /rand = "\*"/.test(rDeps) && /chrono = "\*"/.test(rDeps) && !/store|todo_app|std/.test(rDeps.split('[dependencies]')[1]) && !again
        ? ok('packages: Node and Rust code that uses a package missing from package.json or Cargo.toml gets it added, once') : bad(`packages: ${nDeps} | ${rDeps}`);
      if (L.tool(L.byId('python'))) {
        fs.mkdirSync(path.join(pk, 'p'));
        fs.writeFileSync(path.join(pk, 'p', 'main.py'), 'import os, json\nimport flask\nfrom bs4 import BeautifulSoup\nimport helpers\nfrom . import y\n');
        fs.writeFileSync(path.join(pk, 'p', 'helpers.py'), 'x = 1\n');
        fs.writeFileSync(path.join(pk, 'p', 'requirements.txt'), 'requests\n');
        const pf = await L.fixProject(path.join(pk, 'p'), L.byId('python'), ['main.py', 'helpers.py', 'requirements.txt']);
        fs.readFileSync(path.join(pk, 'p', 'requirements.txt'), 'utf8') === 'requests\nflask\nbeautifulsoup4\n' && pf.length === 1
          ? ok('packages: Python imports missing from requirements.txt are added under their pip names (bs4 is beautifulsoup4)') : bad(`packages python: ${fs.readFileSync(path.join(pk, 'p', 'requirements.txt'), 'utf8')}`);
      }
      /command-line app stays a command-line app/.test(L.planNote(L.byId('python'))) ? ok('languages: the planner keeps a command-line program a command-line program') : bad('planNote');
    }
    {
      // the project index: pieces of code become vectors (here from a stand-in server that counts words), are kept on disk,
      // only changed files are embedded again, and a request finds the closest pieces
      const S = require(path.join(ai, 'src', 'semantic.js'));
      const http = require('http');
      const WORDS = ['jump', 'grounded', 'velocity', 'enemy', 'damage', 'health', 'inventory', 'item', 'save', 'load', 'menu', 'button', 'score', 'sound'];
      const vec = (t) => { const l = t.toLowerCase(); return WORDS.map((w) => (l.split(w).length - 1) + 0.01); };
      let embedCalls = 0;
      let pieces = 0;
      const srv = http.createServer((req, res) => {
        let b = '';
        req.on('data', (d) => { b += d; });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          if (req.url.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: 'nomic-embed-text:latest' }] }));
          const j = JSON.parse(b);
          embedCalls++;
          pieces += j.input.length;
          res.end(JSON.stringify({ data: j.input.map((t, index) => ({ index, embedding: vec(t) })) }));
        });
      });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const port = srv.address().port;
      Object.assign(settings, { 'index.baseUrl': `http://127.0.0.1:${port}/v1`, 'index.model': 'nomic-embed-text', 'index.enabled': true });
      const store = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-index-store-'));
      S.init({ globalStorageUri: { fsPath: store } });
      S._reset();
      const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-index-'));
      const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(pdir, rel)), { recursive: true }); fs.writeFileSync(path.join(pdir, rel), text); };
      const filler = (n, word) => Array.from({ length: n }, (_, i) => `    // ${word} line ${i}`).join('\n');
      put('Assets/Scripts/Movement.cs', `class Movement {\n${filler(60, 'velocity')}\n  void Jump() { if (grounded) body.velocity = up * jumpForce; } // jump jump\n${filler(30, 'grounded')}\n}`);
      put('Assets/Scripts/Combat.cs', `class Combat {\n${filler(70, 'damage')}\n  void Hit(Enemy enemy) { enemy.health -= damage; }\n}`);
      put('Assets/Scripts/Inventory.cs', `class Inventory {\n${filler(40, 'item')}\n}`);
      put('README.md', 'A small game with a save menu.');
      const okNow = await S.available();
      const first = await S.update(pdir);
      const callsAfterFirst = embedCalls;
      const hits = await S.search(pdir, 'the player should jump higher when grounded', 3);
      const text = S.excerpts(pdir, hits, 20000, '');
      // nothing changed: nothing is embedded again; one file changed: only its pieces are
      const piecesBefore = pieces;
      const again = await S.update(pdir);
      const noWork = pieces === piecesBefore && again.embedded === 0;
      await new Promise((r) => setTimeout(r, 20));
      put('Assets/Scripts/Inventory.cs', `class Inventory {\n${filler(10, 'item')}\n  void Save() { save(items); } // save load inventory\n}`);
      fs.unlinkSync(path.join(pdir, 'README.md'));
      const changed = await S.update(pdir);
      // a fresh start reads the index from disk
      S._reset();
      const reloaded = await S.search(pdir, 'save the inventory', 2).catch((e) => [e.message]);
      srv.close();
      const top = hits[0] || {};
      okNow && first.files === 4 && first.chunks > 4 && callsAfterFirst >= 1 && top.rel === 'Assets/Scripts/Movement.cs' && top.start <= 62 && top.end >= 62
        && /Assets\/Scripts\/Movement\.cs, lines \d+-\d+:\n```\n[\s\S]*void Jump\(\)/.test(text)
        && noWork && changed.embedded === 1 && changed.files === 3 && reloaded[0] && reloaded[0].rel === 'Assets/Scripts/Inventory.cs'
        ? ok('index: code becomes vectors once, only changed files are embedded again, it reloads from disk, and a request finds the code it means')
        : bad(`index: ${JSON.stringify({ okNow, first, hits, noWork, changed, reloaded, text: text.slice(0, 300) })}`);
      delete settings['index.baseUrl'];
    }
    {
      // @-mentions: the picker finds files and folders, and @path in a message brings their contents along
      const md = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-at-'));
      const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(md, rel)), { recursive: true }); fs.writeFileSync(path.join(md, rel), text); };
      put('Assets/Scripts/PlayerController.cs', 'class PlayerController {}');
      put('Assets/Scripts/Enemy.cs', 'class Enemy {}');
      put('src/app.py', 'print("hi")');
      put('src/util/helpers.py', 'def helper(): pass');
      put('my notes.txt', 'remember');
      const list = F.listProject(md, 4000);
      const pick = F.mentionMatches(list, 'player', 5);
      const folders = [...F.mentionMatches(list, 'scripts', 5), ...F.mentionMatches(list, 'src', 5)];
      const named = F.mentions('Fix the jump in @PlayerController.cs and look at @src/, also @"my notes.txt". Mail me at a@b.com, @nothing.js', list);
      const text = F.mentionText(md, named, list, 24000);
      pick[0] && pick[0].rel === 'Assets/Scripts/PlayerController.cs' && folders.some((x) => x.folder && x.rel === 'Assets/Scripts') && folders.some((x) => x.folder && x.rel === 'src')
        && named.map((n) => n.rel + (n.folder ? '/' : '')).join('|') === 'Assets/Scripts/PlayerController.cs|src/|my notes.txt'
        && /File Assets\/Scripts\/PlayerController\.cs:\n```\nclass PlayerController/.test(text) && /File src\/util\/helpers\.py/.test(text) && /Folder src\/ has 2 files, all shown above/.test(text) && /remember/.test(text)
        ? ok('mentions: @ finds files and folders, and @file, @folder/ and @"name with spaces" bring their contents along') : bad(`mentions: ${JSON.stringify({ pick, folders, named, text })}`);
    }
    {
      // the project's own rules: Glazecode's file, or what Cursor, Copilot and AGENTS.md users already have
      const rd = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-rules-'));
      const none = F.projectRules(rd);
      fs.mkdirSync(path.join(rd, '.glazecode'));
      fs.writeFileSync(path.join(rd, '.glazecode', 'rules.md'), F.RULES_TEMPLATE);
      const onlyTemplate = F.projectRules(rd);
      fs.writeFileSync(path.join(rd, '.glazecode', 'rules.md'), F.RULES_TEMPLATE.replace('<!--', 'Use tabs, never spaces.\n\n<!--'));
      fs.mkdirSync(path.join(rd, '.cursor', 'rules'), { recursive: true });
      fs.writeFileSync(path.join(rd, '.cursor', 'rules', 'style.mdc'), '---\ndescription: style\nalwaysApply: true\n---\nPrefer early returns.\n');
      fs.writeFileSync(path.join(rd, 'AGENTS.md'), 'Run the tests with pytest.');
      fs.writeFileSync(path.join(rd, '.glazecode', 'rules.md'), `Use tabs, never spaces.\n\n${F.RULES_TEMPLATE}`);
      const both = F.projectRules(rd);
      const prompt = F.rulesPrompt(rd);
      !none.text && !onlyTemplate.text && both.from.join() === '.glazecode/rules.md,AGENTS.md,.cursor/rules/style.mdc'
        && /^From \.glazecode\/rules\.md:\nUse tabs, never spaces\.$/m.test(both.text) && /Prefer early returns\./.test(both.text) && !/alwaysApply|Examples:|Glazecode's AI follows/.test(both.text) && /they win/.test(prompt)
        ? ok('rules: the project\'s rules reach the AI, from .glazecode/rules.md, AGENTS.md and Cursor\'s rules; the untouched template adds nothing') : bad(`rules: ${JSON.stringify(both)}`);
    }
    const engines = { 'add a double jump to my unity game': 'unity', 'a roblox obby with checkpoints': 'roblox', 'unreal engine c++ character': 'unreal', 'godot platformer': 'godot', 'love2d game': 'lua', 'church unity website': null };
    const eng = Object.entries(engines).filter(([t, id]) => ((L.fromText(t) || {}).id || null) !== id);
    const engFiles = [[['Assets/Scripts/Player.cs', 'Assembly-CSharp.csproj', 'ProjectSettings/ProjectVersion.txt'], 'unity'], [['MyGame.uproject', 'Source/MyGame/Hero.cpp'], 'unreal'], [['default.project.json', 'src/server/main.server.luau'], 'roblox'], [['project.godot', 'player.gd'], 'godot'], [['lib/a.ex', 'lib/b.ex', 'mix.exs'], 'other']];
    const engOff = engFiles.filter(([list, id]) => ((L.fromFiles(list) || {}).id || null) !== id);
    !eng.length && !engOff.length && /\.meta files/.test(F.fileRules(false, L.byId('unity'))) && /GENERATED_BODY/.test(F.fileRules(false, L.byId('unreal'))) && /never trust the client/.test(F.fileRules(false, L.byId('roblox')))
      ? ok('engines: Unity, Unreal, Roblox, Godot and LÖVE projects are recognised and get their engine\'s rules; other languages keep to what the project does') : bad(`engines: ${eng.map(([t]) => t)} ${engOff.map(([l]) => l.join(','))}`);
    const udir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-unity-'));
    for (const p of ['Assets/Scripts', 'ProjectSettings', 'Library/ScriptAssemblies', 'Temp']) fs.mkdirSync(path.join(udir, p), { recursive: true });
    fs.writeFileSync(path.join(udir, 'Assets/Scripts/Player.cs'), 'public class Player : MonoBehaviour {\n    void Jump() {}\n}\n');
    fs.writeFileSync(path.join(udir, 'Assets/Scripts/Player.cs.meta'), 'guid: 1');
    fs.writeFileSync(path.join(udir, 'Assets/hero.png'), 'png');
    fs.writeFileSync(path.join(udir, 'Library/ScriptAssemblies/x.cs'), 'junk');
    fs.writeFileSync(path.join(udir, 'ProjectSettings/ProjectVersion.txt'), 'm_EditorVersion: 2022.3.0f1');
    const ulist = F.listProject(udir, 100);
    ulist.includes('Assets/Scripts/Player.cs') && !ulist.some((x) => /\.meta$|\.png$|^Library|^Temp/.test(x)) && L.fromFiles(ulist).id === 'unity'
      ? ok('engines: Unity\'s Library and Temp folders, .meta files and images are never listed or sent to the model') : bad(`engines listing: ${ulist}`);
    // a big project: what matters for the request in full, a map of the rest, and READ / SEARCH for more
    const big = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-big-'));
    fs.mkdirSync(path.join(big, 'src'));
    for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(big, 'src', `module${i}.py`), `class Thing${i}:\n    def run(self):\n        return ${i}\n${'# filler line\n'.repeat(60)}`);
    fs.writeFileSync(path.join(big, 'src', 'inventory.py'), 'class Inventory:\n    def add_item(self, item):\n        self.items.append(item)\n');
    const bs = F.projectSnapshot(big, 6000, null, 'the inventory add_item crashes when the bag is full');
    const firstShown = (bs.text.match(/^```\w+ (\S+)/m) || [])[1];
    const lk = F.lookups('Let me look first.\nREAD src/module7.py\nSEARCH return 12\n```py\nREAD not this\n```');
    const lr = F.lookUp(big, lk);
    bs.big && firstShown === 'src/inventory.py' && /Project map[\s\S]*class Thing\d+/.test(bs.text) && bs.text.length <= 6000 && lk.length === 2 && /class Thing7/.test(lr.text) && /src\/module12\.py:3: return 12/.test(lr.text)
      ? ok('big projects: the file the request is about comes in full, the rest as a map of what each declares, and READ/SEARCH fetch more') : bad(`big project: ${firstShown} ${bs.text.length} ${JSON.stringify(lk)}`);
    {
      fs.writeFileSync(path.join(big, 'src', 'long.py'), Array.from({ length: 400 }, (_, i) => (i % 50 === 0 ? `def step_${i}(x):` : `    x += ${i}`)).join('\n'));
      fs.writeFileSync(path.join(big, 'src', 'engine.py'), `${'# padding line for a long file\n'.repeat(150)}# blows up when the core runs too hot\ndef explode_reactor(core):\n    core.temperature = 9000\n    return "boom"\n${'# more padding\n'.repeat(100)}`);
      const ex = F.projectSnapshot(big, 6000, null, 'where does the reactor explode?');
      /^Where the words of the request appear[\s\S]*src\/engine\.py, lines \d+-\d+ \(part of a longer file\):\n```\n[\s\S]*# blows up[\s\S]*def explode_reactor\(core\):[\s\S]*return "boom"\n```/.test(ex.text)
        ? ok('big projects: the code around the request\'s rare words comes first, even from a file too long to show whole') : bad(`excerpts: ${ex.text.slice(0, 400)}`);
      const part = F.lookUp(big, F.lookups('READ src/long.py 51-53\nREAD long.py'), 3000);
      /src\/long\.py lines 51-53 of 400:\n```\n {3}51 {2}def step_50\(x\):\n {3}52 {6}x \+= 51/.test(part.text) && /has 400 lines, too long[\s\S]* {2}351 {2}def step_350\(x\)/.test(part.text) && part.text.length < 3500
        ? ok('big projects: READ gives part of a long file by line numbers, and a long file by itself as a map of where everything is') : bad(`READ ranges: ${part.text.slice(0, 300)}`);
    }
    {
      const stuck = `Here it is:\n\`\`\`js\nconst re = /^usage: ${' .+? [-a-z]+'.repeat(400)}`;
      const map = `level = [\n${'  [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],\n'.repeat(80)}]`;
      const cutAt = F.loopStart(stuck);
      const notes = ['uses fs to read and write the file', 'uses path to handle all the paths', 'checks the input of the done command', 'logs the address when it starts up'].map((l) => `- The program ${l}.\n`).join('');
      const listed = `Done.\n\`\`\`js a.js\nrun();\n\`\`\`\n${notes.repeat(6)}- The pro`;
      const listAt = F.loopStart(listed);
      const open = F.untilLoop('Done.\n```js a.js\nrun();\n```\n```remember\n- a fact');
      const loopsOk = listAt > 0 && listAt < 40 + notes.length && listed.slice(0, listAt).endsWith('starts up.\n') && F.loopStart(notes.repeat(2)) === -1
        && open.whole && !/remember/.test(open.text) && !F.untilLoop('```js a.js\nrun(').whole && F.endlessNotes(`x\n\`\`\`remember\n${notes.repeat(3)}`) === 2 && F.endlessNotes('```remember\n- one\n```') === -1;
      loopsOk ? ok('answers: a list that starts over and over is a loop too, and files written before it count') : bad(`loop of lines: ${listAt} ${JSON.stringify(open)}`);
      cutAt > 0 && cutAt < 80 && F.loopStart(map) === -1 && F.loopStart('short') === -1
        ? ok('answers: a model stuck repeating itself is stopped where the loop starts; a long tile map is not a loop') : bad(`loop: ${cutAt} ${F.loopStart(map)}`);
    }
    JSON.stringify(F.outline('UCLASS()\nclass G_API AHero : public ACharacter\n{\n    void Dash(float Power);\n    return Foo(x);\n', 30, 'Hero.h')) === '["UCLASS()","class G_API AHero : public ACharacter","void Dash(float Power)"]' && F.outline('def a():\nx = { type: 1 }\nmodule.exports = {}\n').length === 1
      ? ok('big projects: the map lists declarations in Python, C++ headers and more, not ordinary lines') : bad('outline');
    // the Run tab: steps run in order, a failing program is reported with what it printed
    vscodeStub.window.createTerminal = (o) => { o.pty.open(); return { show() {}, dispose() {} }; };
    vscodeStub.ThemeIcon = class {};
    vscodeStub.EventEmitter = vscodeStub.EventEmitter || class { constructor() { this.fns = []; this.event = (f) => this.fns.push(f); } fire(x) { this.fns.forEach((f) => f(x)); } dispose() {} };
    const R = require(path.join(ai, 'src', 'runner.js'));
    let marked = false;
    let url = '';
    const r1 = await R.run(rdir, [{ mkdir: 'build' }, [process.execPath, '-e', 'console.log("prepared")'], { done: () => { marked = true; } }, [process.execPath, '-e', 'console.log("listening on http://127.0.0.1:8123"); console.error("boom"); process.exit(3)']], { onUrl: (u) => { url = u; } });
    r1.code === 3 && r1.last && /prepared[\s\S]*boom/.test(r1.output) && marked && fs.existsSync(path.join(rdir, 'build')) && url === 'http://127.0.0.1:8123'
      ? ok('run: prepares, then runs the program; its exit code, output and server address come back') : bad(`run: ${JSON.stringify({ code: r1.code, last: r1.last, marked, url })}`);
    const r2 = await R.run(rdir, [[process.execPath, '-e', 'process.exit(1)'], [process.execPath, '-e', 'console.log("never")']]);
    r2.code === 1 && !r2.last && !/never/.test(r2.output) ? ok('run: a failing preparation step stops before the program') : bad('run: failed step');
    {
      // a command-line program started without arguments prints its usage: that asks for arguments, it is no crash;
      // a line typed in the Run tab afterwards runs it again with them
      let pty = null;
      const keep = vscodeStub.window.createTerminal;
      vscodeStub.window.createTerminal = (o) => { pty = o.pty; o.pty.open(); return { show() {}, dispose() {} }; };
      const udir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-args-'));
      let again = null;
      const prog = [process.execPath, '-e', 'const a = process.argv.slice(1); if (!a.length) { console.log("Usage: todo <command> [args]"); process.exit(1); } console.log("got " + JSON.stringify(a));'];
      const r3 = await R.run(udir, [prog], { onRerun: (x) => { again = x; } });
      pty.handleInput('add "buy milk"\r');
      for (let i = 0; i < 50 && !again; i++) await new Promise((res) => setTimeout(res, 100));
      vscodeStub.window.createTerminal = keep;
      const usageOk = L.usage(r3.output) === 'Usage: todo <command> [args]' && !L.usage('Traceback (most recent call last):\n  File "a.py"\nusage: x') && !L.usage('hello');
      r3.code === 1 && r3.last && usageOk && again && again.code === 0 && /got \["add","buy milk"\]/.test(again.output)
        && JSON.stringify(R.withArgs(['cargo', 'run', '--quiet'], ['list'])) === '["cargo","run","--quiet","--","list"]'
        ? ok('run: a program that prints its usage asks for arguments, and a line typed in the Run tab runs it with them') : bad(`run args: ${JSON.stringify({ r3: r3.code, usageOk, again })}`);
    }
    // a real compiler, when this PC has one
    const pyTool = L.tool(L.byId('python'));
    if (pyTool) {
      fs.writeFileSync(path.join(pdir, 'util.py'), 'def go(:\n    pass\n');
      const pe = await L.checkProject(pdir, L.byId('python'), ['main.py', 'util.py']);
      fs.writeFileSync(path.join(pdir, 'util.py'), 'def go():\n    pass\n');
      const pf = await L.checkProject(pdir, L.byId('python'), ['main.py', 'util.py']);
      pe && pe.length === 1 && /^util\.py:1 SyntaxError/.test(pe[0]) && pf && !pf.length ? ok('languages: Python on this PC finds a syntax error, and passes the fixed file') : bad(`python check: ${pe} / ${pf}`);
    } else ok('languages: Python check skipped (not installed here)');
  }
  // ---------- dev server runner (fake "npm run dev" that prints a Vite-style URL) ----------
  {
    const os = require('os');
    vscodeStub.window.createTerminal = (o) => { o.pty.open(); return { show() {}, dispose() {} }; };
    vscodeStub.ThemeIcon = class {};
    const D = require(path.join(ai, 'src', 'devserver.js'));
    {
      const app = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-react-'));
      fs.mkdirSync(path.join(app, 'src'));
      fs.writeFileSync(path.join(app, 'index.html'), '<div id="root"></div><script type="module" src="/src/main.jsx"></script>');
      fs.writeFileSync(path.join(app, 'src', 'main.jsx'), "import App from './App';");
      fs.writeFileSync(path.join(app, 'src', 'App.jsx'), "import { Dog } from 'lucide-react';\nexport default function App() { return <Dog />; }");
      const add = D.missingReactFiles(app);
      const pkg = add && JSON.parse(add['package.json']);
      pkg && pkg.scripts.dev === 'vite' && pkg.dependencies['lucide-react'] && pkg.devDependencies['@vitejs/plugin-react'] && /react\(\)/.test(add['vite.config.js'])
        ? ok('devserver: a React app the AI wrote without package.json gets one (and a vite config)') : bad('devserver: missing React files');
      fs.writeFileSync(path.join(app, 'package.json'), add['package.json']);
      D.missingReactFiles(app) === null ? ok('devserver: a project with package.json is left alone') : bad('devserver: package.json overwritten');
      const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-plain-'));
      fs.writeFileSync(path.join(plain, 'index.html'), '<script src="script.js"></script>');
      D.missingReactFiles(plain) === null ? ok('devserver: a plain HTML site gets no package.json') : bad('devserver: plain site');
    }
    {
      {
        const A = require(path.join(ai, 'src', 'autofix.js'));
        const p = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-fix-'));
        fs.mkdirSync(path.join(p, 'src', 'components'), { recursive: true });
        fs.writeFileSync(path.join(p, 'src', 'App.jsx'), "import Hero from './components/Hero';\nimport { Header } from './components/Header';\nexport default function App() { const [a] = useState(0); return <><Header /><Hero /></>; }\n");
        fs.writeFileSync(path.join(p, 'src', 'components', 'Hero.jsx'), "import { Dog } from 'lucide-react';\nexport function Hero() { return <p><Phone size={20} /><Dog /></p>; }\n");
        fs.writeFileSync(path.join(p, 'src', 'components', 'Header.jsx'), 'export default function Header() { return <header />; }\n');
        const ch1 = A.fixProject(p);
        const app = fs.readFileSync(path.join(p, 'src', 'App.jsx'), 'utf8');
        const hero = fs.readFileSync(path.join(p, 'src', 'components', 'Hero.jsx'), 'utf8');
        const header = fs.readFileSync(path.join(p, 'src', 'components', 'Header.jsx'), 'utf8');
        /import \{ useState \} from 'react'/.test(app) && /import \{ Dog, Phone \} from 'lucide-react'/.test(hero) && /export default Hero;/.test(hero) && /export \{ Header \};/.test(header) && A.fixProject(p).length === 0 && ch1.length === 4
          ? ok('autofix: hooks, icons and default/named export mismatches are fixed without the AI, once') : bad(`autofix: ${JSON.stringify(ch1)}`);
        fs.writeFileSync(path.join(p, 'src', 'App.jsx'), '\`\`\`jsx\nsrc/App.jsx\n' + app + '\`\`\`\n');
        const md = A.fixProject(p);
        md.length === 1 && md[0].kind === 'markdown-in-code' && fs.readFileSync(path.join(p, 'src', 'App.jsx'), 'utf8') === app ? ok('autofix: markdown fences and a path line left in a code file are removed') : bad(`autofix markdown: ${JSON.stringify(md)}`);
      }
      {
        const W = require(path.join(ai, 'src', 'website.js'));
        const kinds = ['i want dog shop', 'webstránka pre zverimex', 'a café in Graz', 'plumber in Bratislava', 'a local dog shop with dog food and toys', 'bakery shop in Vienna'].map((g) => W.steps(W.parseBrief('Name: X\nBusiness: ' + g + '\nSections: services, about, reviews, faq', { goal: g })).map((x) => x.title)[2]);
        kinds.join('|') === 'Products|Products|Menu|Services|Products|Menu' ? ok('website: a shop shows its products, a café its menu, a plumber his services') : bad(`website kinds: ${kinds}`);
        const hero = W.repairJsx('src/components/Hero.jsx', '<section className="bg-primary text-on-primary"><p>Call <a href="tel:1" className="text-primary">1</a> <a className="bg-bg text-primary">Go</a></p></section>');
        /href="tel:1" className="text-on-primary"/.test(hero) && /bg-bg text-(primary|ink)"/.test(hero) ? ok('website: a link in the colour of its own block becomes readable') : bad(`block link: ${hero}`);
        const form = W.repairJsx('src/components/Contact.jsx', "import React from 'react';\nconst Contact = () => {\n  return (<form onSubmit={(e) => { e.preventDefault(); alert('Thanks'); }}><button>Send</button><p role=\"status\">Thanks!</p></form>);\n};\nexport default Contact;");
        /\{sent && <p role="status">/.test(form) && /setSent\(true\)/.test(form) && !/alert\(/.test(form) && /useState\(false\)/.test(form) && /import React, \{ useState \} from 'react'/.test(form)
          ? ok('website: the thank-you message waits until the form is sent') : bad(`status: ${form}`);
        const foot = W.repairJsx('src/components/Footer.jsx', "import { Menu, X, Phone } from 'lucide-react';\nexport default function Footer() { return <footer><div className=\"flex items-center\"><h3>Name</h3><p>Phone: line</p></div></footer>; }");
        /flex flex-col items-center/.test(foot) && !/lucide-react/.test(foot) ? ok('website: name and tagline stack, unused icon imports go') : bad(`footer: ${foot}`);
        const faq = W.repairJsx('src/components/Faq.jsx', "import { Check } from 'lucide-react';\nexport default function Faq() { return <section id=\"faq\"><details><summary>Q <Check size={20} /></summary>A</details></section>; }");
        /<ChevronDown size/.test(faq) && /import \{ ChevronDown \} from 'lucide-react'/.test(faq) ? ok('website: questions open with a chevron, not a tick') : bad(`faq: ${faq}`);
        {
          const sec = '<section id="prices" className="bg-surface text-ink max-w-6xl mx-auto px-6 py-24"><h2>Products</h2></section>';
          const kept = W.repairJsx('src/components/Prices.jsx', sec, null, { prices: 'bg' });
          /<section id="prices" className="bg-bg text-ink py-24"><div className="max-w-6xl mx-auto px-6"><h2>/.test(kept) && W.repairJsx('src/components/Prices.jsx', sec) === W.repairJsx('src/components/Prices.jsx', sec, null, null)
            && /bg-surface/.test(W.repairJsx('src/components/Prices.jsx', sec))
            ? ok('website: a section keeps its planned background and fills the page width') : bad(`tone: ${kept}`);
          const b = W.parseBrief('Name: X\nBusiness: dog shop\nSections: services, about, faq', { goal: 'i want dog shop' });
          const list = W.steps(b);
          /#prices "Products"/.test(W.stepPrompt('i want dog shop', b, list, 0)) ? ok('website: the menu bar names sections as the page does (Products, not Prices)') : bad('header link labels');
        }
        W.lintHeadings('src/components/About.jsx', '<h2>Find Your Perfect Pup Pal</h2>', { 'src/components/Hero.jsx': '<h1 className="a">Find Your Perfect Pup Pal</h1>' }).length === 1 ? ok('website: a section heading that repeats the headline is flagged') : bad('lint h1 repeat');
        W.lint('src/components/About.jsx', '<h2 className="x">Welcome to Fuzzy Paws</h2>').length === 1 ? ok('website: a greeting as a section heading is flagged') : bad('lint h2 greeting');
      }
      {
        const host = fs.readFileSync(path.join(ai, 'src', 'chat.js'), 'utf8');
        const view = fs.readFileSync(path.join(ai, 'media', 'chat.js'), 'utf8');
        const handles = ['projects', 'pickFolder', 'openProject', 'scratch'].every((m) => host.includes(`case '${m}':`));
        const sends = ['scratch', 'pickFolder'].every((a) => view.includes(`data-act="${a}"`)) && /type: 'openProject', root: d\.proj/.test(view) && /id="projBtn"/.test(view);
        const fresh = /context\.globalState\.get\(FRESH_KEY\)/.test(host) && /update\(FRESH_KEY, true\)[\s\S]*?vscode\.openFolder/.test(host) && /update\(FRESH_KEY, true\)[\s\S]*?closeFolder/.test(host);
        handles && sends && fresh ? ok('chat: project picker opens a folder, a recent project or starts from scratch, each with a new chat') : bad(`project picker: ${handles} ${sends} ${fresh}`);
      }
      {
        // Help improve Glazecode: nothing while off, only known names, gone when turned off, and the server takes nothing else
        const app = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-stats-'));
        fs.writeFileSync(path.join(app, 'product.json'), JSON.stringify({ glazecodeVersion: '0.4.2', glazecodeStats: 'https://stats.example.test/v1/counts' }));
        let onCfg = null;
        const keep = { env: vscodeStub.env, commands: vscodeStub.commands, on: vscodeStub.workspace.onDidChangeConfiguration };
        vscodeStub.env = { appRoot: app };
        vscodeStub.commands = { registerCommand: () => ({ dispose() {} }) };
        vscodeStub.workspace.onDidChangeConfiguration = (fn) => { onCfg = fn; return { dispose() {} }; };
        const S = require(path.join(ai, 'src', 'stats.js'));
        const mem = new Map();
        S.init({ globalState: { get: (x) => mem.get(x), update: async (x, v) => { mem.set(x, v); } }, subscriptions: [] });
        S.count('repair.header-menu');
        const whileOff = mem.get('glazecode.stats.pending');
        settings.shareCounts = true;
        S.count('repair.header-menu'); S.count('repair.header-menu'); S.count('error.undefined-component');
        S.count('C:\\Users\\me\\secret'); S.count('repair.Header Menu'); S.count('my-dog-shop'); S.count('repair.a.b.c.d');
        const today = Object.values(mem.get('glazecode.stats.pending') || {})[0] || {};
        const counted = JSON.stringify(today) === '{"repair.header-menu":2,"error.undefined-component":1}';
        const report = S.report('2026-12-14', today);
        const sizes = ['glazecode-qwen2.5-coder-7b:8k', 'qwen2.5-coder:14b', 'llama3.2:3b', 'my-private-model'].map(S.sizeOf).join();
        settings.shareCounts = false;
        onCfg({ affectsConfiguration: (x) => x === 'glazecode.shareCounts' });
        const gone = mem.get('glazecode.stats.pending') === undefined;
        delete settings.shareCounts;
        let asked = 0;
        const keepMsg = vscodeStub.window.showInformationMessage;
        vscodeStub.window.showInformationMessage = async () => { asked++; return undefined; }; // closed without answering
        await S.maybeAsk(); await S.maybeAsk();
        vscodeStub.window.showInformationMessage = keepMsg;
        if (keepMsg === undefined) delete vscodeStub.window.showInformationMessage;
        asked === 1 && !S.enabled() && /setTimeout\(\(\) => maybeAsk\(\)/.test(fs.readFileSync(path.join(ai, 'src', 'stats.js'), 'utf8'))
          ? ok('stats: asked once at first start; closing the question leaves it off') : bad(`stats ask: ${asked}`);
        const put = (o, key, v) => { if (v === undefined) delete o[key]; else o[key] = v; };
        put(vscodeStub, 'env', keep.env); put(vscodeStub, 'commands', keep.commands); put(vscodeStub.workspace, 'onDidChangeConfiguration', keep.on);
        !whileOff && counted && gone && Object.keys(report).join() === 'v,version,day,counts' && report.version === '0.4.2' && sizes === '7-9b,13-16b,up-to-4b,unknown'
          ? ok('stats: counts only while switched on, only known names, deleted when switched off') : bad(`stats: ${!whileOff} ${counted} ${gone} ${sizes} ${JSON.stringify(today)}`);
        const H2 = require(path.join(ai, 'src', 'hints.js'));
        ['Failed to resolve import "./x" from "src/App.jsx"', 'Phone is not defined', "Unexpected token '<'", 'src/App.jsx: the heading "Welcome" is a greeting. Replace it'].map(H2.kind).join() === 'missing-file,undefined-component,raw-jsx,greeting-heading'
          ? ok('stats: errors are counted by kind, never by their text') : bad('error kinds');
        const mjs = path.join(app, 'worker.mjs');
        fs.copyFileSync(path.join(__dirname, '..', 'server', 'stats', 'worker.js'), mjs);
        const W = await import(require('url').pathToFileURL(mjs).href);
        const day = new Date().toISOString().slice(0, 10);
        const good = { v: 1, version: '0.4.2', day, counts: { 'repair.header-menu': 2 } };
        const refused = [
          { ...good, counts: { 'C:\\Users\\me': 1 } }, { ...good, counts: { 'repair.x': 1.5 } }, { ...good, version: 'abc' },
          { ...good, day: '2020-01-01' }, { ...good, counts: {} }, { ...good, v: 2 }, { ...good, counts: { 'repair.x': 1 }, extra: 1 } && { ...good, counts: [] },
        ].every((r) => W.check(r));
        W.check(good) === '' && refused ? ok('stats server: takes the counts Glazecode sends, refuses anything else') : bad('stats server check');
      }
      {
        // Linux and macOS: the same rebranding on their folder layouts
        const fake = (res, extra) => {
          fs.mkdirSync(path.join(res, 'extensions'), { recursive: true });
          fs.writeFileSync(path.join(res, 'product.json'), JSON.stringify({ nameShort: 'VSCodium', nameLong: 'VSCodium', applicationName: 'codium' }));
          extra();
        };
        const linux = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-linux-'));
        fake(path.join(linux, 'resources', 'app'), () => {
          fs.writeFileSync(path.join(linux, 'codium'), 'ELF');
          fs.mkdirSync(path.join(linux, 'bin'));
          fs.writeFileSync(path.join(linux, 'bin', 'codium'), '#!/usr/bin/env sh\nELECTRON="$VSCODE_PATH/codium"\n');
          fs.mkdirSync(path.join(linux, 'resources', 'app', 'resources', 'linux'), { recursive: true });
          fs.writeFileSync(path.join(linux, 'resources', 'app', 'resources', 'linux', 'code.png'), 'old');
        });
        const mac = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gc-mac-')), 'Glazecode.app');
        const macRes = path.join(mac, 'Contents', 'Resources', 'app');
        fake(macRes, () => {
          fs.mkdirSync(path.join(macRes, 'bin'));
          fs.writeFileSync(path.join(macRes, 'bin', 'codium'), '#!/usr/bin/env bash\nELECTRON="$CONTENTS/MacOS/Electron"\n');
        });
        const { execFileSync } = require('child_process');
        const patch = (dir) => execFileSync(process.execPath, [path.join(__dirname, 'patch-app.js'), dir, '9.9.9'], { encoding: 'utf8' });
        patch(linux); patch(mac);
        const lp = JSON.parse(fs.readFileSync(path.join(linux, 'resources', 'app', 'product.json'), 'utf8'));
        const mp = JSON.parse(fs.readFileSync(path.join(macRes, 'product.json'), 'utf8'));
        const linuxOk = lp.nameShort === 'Glazecode' && lp.glazecodeVersion === '9.9.9' && fs.existsSync(path.join(linux, 'glazecode')) && !fs.existsSync(path.join(linux, 'codium'))
          && /\$VSCODE_PATH\/glazecode"/.test(fs.readFileSync(path.join(linux, 'bin', 'glazecode'), 'utf8')) && fs.existsSync(path.join(linux, 'resources', 'app', 'extensions', 'glazecode-core', 'package.json'))
          && fs.readFileSync(path.join(linux, 'resources', 'app', 'resources', 'linux', 'code.png'), 'utf8') !== 'old';
        const macOk = mp.nameShort === 'Glazecode' && fs.existsSync(path.join(macRes, 'bin', 'glazecode')) && fs.existsSync(path.join(macRes, 'extensions', 'glazecode-core', 'package.json'));
        linuxOk && macOk ? ok('build: the Linux folder and the macOS app are rebranded like the Windows one') : bad(`build linux/mac: ${linuxOk} ${macOk}`);
        const U = require(path.join(ai, 'src', 'updater.js'));
        const A = (...n) => n.map((name) => ({ name }));
        const win = A('Glazecode-Setup-x64-1.0.0.exe', 'Glazecode-win32-x64-1.0.0-portable.zip', 'SHA256SUMS.txt');
        const all = [...win, ...A('Glazecode-darwin-arm64-1.0.0.dmg', 'Glazecode-darwin-x64-1.0.0.dmg', 'Glazecode-linux-x64-1.0.0.tar.gz')];
        U.ready(win, true, 'win32') && !U.ready(win, false, 'darwin', 'arm64') && U.ready(all, false, 'darwin', 'arm64') && !U.ready(A('Glazecode-darwin-x64-1.0.0.dmg'), false, 'darwin', 'arm64') && !U.ready(win, false, 'linux') && U.ready(all, false, 'linux')
          ? ok('updater: a new version is offered on each system only once its own download is there') : bad('updater per system');
        const SI = require(path.join(ai, 'src', 'selfinstall.js'));
        const rel = [...all, ...A('glazecode_1.0.0_amd64.deb')];
        const name = (k, arch) => (SI.pickAsset(rel, k, arch) || {}).name;
        name('mac', 'arm64') === 'Glazecode-darwin-arm64-1.0.0.dmg' && name('mac', 'x64') === 'Glazecode-darwin-x64-1.0.0.dmg' && name('tar') === 'Glazecode-linux-x64-1.0.0.tar.gz' && name('deb') === 'glazecode_1.0.0_amd64.deb'
          && U.ready(rel, { kind: 'deb' }, 'linux') && !U.ready(all, { kind: 'deb' }, 'linux') && !U.ready(rel.filter((a) => a.name !== 'SHA256SUMS.txt'), { kind: 'mac' }, 'darwin', 'arm64')
          ? ok('updater: macOS and Linux get the file they were installed from, and only with checksums') : bad('updater: file per system');
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-self-'));
        const lin = path.join(home, 'Glazecode'), app = path.join(home, 'Glazecode.app');
        fs.mkdirSync(path.join(lin, 'resources', 'app'), { recursive: true });
        fs.mkdirSync(path.join(app, 'Contents', 'Resources', 'app'), { recursive: true });
        fs.writeFileSync(path.join(lin, 'glazecode'), '');
        const onLinux = (o) => SI.detect(path.join(lin, 'resources', 'app'), { platform: 'linux', arch: 'x64', env: {}, ...o });
        const onMac = SI.detect(path.join(app, 'Contents', 'Resources', 'app'), { platform: 'darwin' });
        onLinux().kind === 'tar' && onLinux().target === lin && !onLinux({ env: { FLATPAK_ID: 'x' } }) && !onLinux({ arch: 'arm64' }) && onMac.kind === 'mac' && onMac.target === app && !SI.detect('/opt/none/resources/app', { platform: 'linux', arch: 'x64', env: {} })
          ? ok('updater: knows which copies can update themselves (not Flatpak, not a folder it cannot change)') : bad('updater: self install');
        fs.rmSync(home, { recursive: true, force: true });
      }
      const H = require(path.join(ai, 'src', 'hints.js'));
      /does not exist/.test(H.hint('Failed to resolve import "./components/Menu" from "src/App.jsx"'))
        && /not installed/.test(H.hint('Failed to resolve import "axios" from "src/App.jsx"'))
        && /lucide-react/.test(H.hint('Browser console: Uncaught ReferenceError: Phone is not defined'))
        && /from 'react'/.test(H.hint('useState is not defined'))
        && /not served by Vite/.test(H.hint("Browser console: Uncaught SyntaxError: Unexpected token '<'"))
        && /Rename it to \.jsx/.test(H.hint("src/App.js:5:10 Unexpected token '<'"))
        && H.hint('something odd happened') === ''
        ? ok('repair: errors come with a plain hint on how to fix them') : bad('repair hints');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-hint-'));
      fs.mkdirSync(path.join(dir, 'src'));
      fs.writeFileSync(path.join(dir, 'src', 'App.jsx'), 'a\nb\nc\nd\ne\nf\ng\nh');
      const sn = H.snippet('src/App.jsx:5:2 Unexpected token', dir);
      /> +5 \| e/.test(sn) && /  +2 \| b/.test(sn) && /  +8 \| h/.test(sn) && H.snippet('../../etc/passwd:1:1 x', dir) === '' ? ok('repair: errors show the lines they point at (only inside the project)') : bad(`repair snippet: ${sn}`);
      const chatSrc = fs.readFileSync(path.join(ai, 'src', 'chat.js'), 'utf8');
      /hints\.explain\(errs, root\)/.test(chatSrc) && /exactly the same errors came back/.test(chatSrc) && /missingReactFiles\(run\.root\)/.test(chatSrc)
        ? ok('repair: uses the hints, notices a fix that changed nothing, adds a missing package.json itself') : bad('repair wiring');
      const P = require(path.join(ai, 'src', 'plan.js'));
      P.needsPlan('i want dog shop') && P.needsPlan('chcem web pre psí obchod') && !P.needsPlan('fix the header on the page', { projectFiles: 12 }) && !P.needsPlan('what is a website?')
        ? ok('plan: a website request starts the website builder however it is phrased') : bad('plan: website start');
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-dev-'));
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'fake-vite.js'), "console.log('\\x1b[32m  VITE v5.4.0  ready\\x1b[0m\\n  ➜  Local:   \\x1b[36mhttp://localhost:5199/\\x1b[0m'); setInterval(() => {}, 1000);");
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { dev: 'node fake-vite.js' } }));
    D.hasDevScript(dir) ? ok('devserver: detects npm project with dev script') : bad('devserver: dev script');
    try {
      const url = await D.ensure(dir);
      url === 'http://localhost:5199/' ? ok('devserver: starts dev server and reads its URL') : bad(`devserver url: ${url}`);
      (await D.ensure(dir)) === url ? ok('devserver: reuses the running server') : bad('devserver: second start');
      D.tail(dir).includes('VITE v5.4.0') ? ok('devserver: keeps terminal output for error reports') : bad('devserver tail');
    } catch (e) { bad(`devserver: ${e.message}`); }
    D.stop(dir);
    await new Promise((r) => setTimeout(r, 800));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }

  // ---------- preview server ----------
  {
    const P = require(path.join(ai, 'src', 'preview.js'));
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-prev-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(dir, 'App.jsx'), 'const App = () => <h1/>;');
    P._setRoot(dir);
    const srv = http.createServer(P._handle);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    const get = (u) => new Promise((r) => http.get(base + u, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => r({ s: res.statusCode, t: res.headers['content-type'], b })); }));
    const idx = await get('/');
    idx.s === 200 && idx.b.includes('/__glazecode/reload') && idx.b.indexOf('__glazecode') < idx.b.indexOf('</body>') ? ok('preview: serves index.html with live reload') : bad(`preview index ${idx.s}`);
    const jsx = await get('/App.jsx');
    jsx.s === 200 && /javascript/.test(jsx.t) ? ok('preview: serves .jsx for React') : bad(`preview jsx ${jsx.s} ${jsx.t}`);
    idx.b.indexOf('/__glazecode/error') < idx.b.indexOf('<div id="root">') ? ok('preview: error reporter runs before the page') : bad('preview: reporter position');
    P.clearErrors();
    await new Promise((r) => { const q = http.request(base + '/__glazecode/error', { method: 'POST' }, (s) => { s.resume(); s.on('end', r); }); q.end('ReferenceError: Dogs is not defined'); });
    const got = P.takeErrors();
    got[0] === 'ReferenceError: Dogs is not defined' ? ok('preview: page errors reach Glazecode') : bad(`preview errors: ${JSON.stringify(got)}`);
    const esc = await get('/..%2F..%2Fwindows%2Fwin.ini');
    esc.s === 403 || esc.s === 404 ? ok('preview: refuses files outside the project') : bad(`preview escape ${esc.s}`);
    // proxy mode (Vite): HTML gets the reporter, assets and websockets pass through
    const net = require('net');
    const vite = http.createServer((q, s) => {
      if (q.url === '/') { s.writeHead(200, { 'Content-Type': 'text/html' }); s.end('<html><head></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>'); return; }
      s.writeHead(200, { 'Content-Type': 'text/javascript' }); s.end('/* main */');
    });
    vite.on('upgrade', (q, sock) => { sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); sock.on('data', (d) => sock.write(d)); });
    await new Promise((r) => vite.listen(0, '127.0.0.1', r));
    P._setDev(`http://127.0.0.1:${vite.address().port}/`);
    srv.on('upgrade', (q, s, h) => require(path.join(ai, 'src', 'preview.js'))._upgrade(q, s, h));
    const pv = await get('/');
    pv.b.includes('/__glazecode/error') && pv.b.includes('/src/main.jsx') ? ok('preview: proxies the Vite dev server and adds the error reporter') : bad(`proxy html: ${pv.s} ${pv.b.slice(0, 80)}`);
    (await get('/src/main.jsx')).b === '/* main */' ? ok('preview: proxies Vite modules unchanged') : bad('proxy module');
    const echo = await new Promise((resolve) => {
      const s = net.connect(srv.address().port, '127.0.0.1', () => s.write('GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));
      let buf = '';
      s.on('data', (d) => { buf += d; if (buf.includes('101') && !buf.includes('ping')) s.write('ping'); if (buf.includes('ping')) { s.destroy(); resolve(true); } });
      setTimeout(() => { s.destroy(); resolve(false); }, 3000);
    });
    echo ? ok('preview: hot-reload websocket passes through') : bad('proxy websocket');
    P._setDev(null);
    vite.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---- chat history store
  {
    const chats = require('../ai/src/chats');
    const expect = (c, m) => (c ? ok(m) : bad(m));
    const mem = new Map();
    const state = { get: (k) => mem.get(k), update: async (k, v) => { mem.set(k, v); } };
    await chats.put(state, { id: 'a', messages: [{ role: 'assistant', content: 'hi' }], projectRoot: null });
    expect(chats.list(state).length === 0, 'chats: a chat with no question is not kept');
    await chats.put(state, { id: 'a', messages: [{ role: 'user', content: 'make a website about dogs please' }, { role: 'assistant', content: 'ok' }], projectRoot: 'C:/p/dogs' });
    await new Promise((r) => setTimeout(r, 5));
    await chats.put(state, { id: 'b', messages: [{ role: 'user', display: 'second chat', content: 'second chat + context' }], projectRoot: null });
    const l = chats.list(state);
    expect(l.length === 2 && l[0].id === 'b' && l[1].title === 'make a website about dogs please', 'chats: newest first, titled by first question');
    expect(l[0].title === 'second chat', 'chats: title uses what the user typed, not the added context');
    await chats.put(state, { id: 'a', messages: [{ role: 'user', content: 'make a website about dogs please' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'more' }], projectRoot: 'C:/p/dogs' });
    expect(chats.list(state)[0].id === 'a' && chats.list(state).length === 2, 'chats: updating moves it to the top without duplicating');
    await chats.remove(state, 'a');
    expect(chats.list(state).map((c) => c.id).join() === 'b', 'chats: delete');
    for (let i = 0; i < 50; i++) await chats.put(state, { id: 'x' + i, messages: [{ role: 'user', content: 'q' + i }] });
    expect(chats.list(state).length === 40, 'chats: keeps at most 40');
    expect(chats.titleOf([{ role: 'user', content: 'x'.repeat(200) }]).length === 68, 'chats: long titles shortened');
    expect(chats.ago(Date.now() - 3 * 3600e3) === '3 h ago', 'chats: relative time');
  }


  // ---- settings page
  {
    const expect = (c, m) => (c ? ok(m) : bad(m));
    const pkgj = JSON.parse(fs.readFileSync(path.join(ai, 'package.json'), 'utf8'));
    const props = (Array.isArray(pkgj.contributes.configuration) ? pkgj.contributes.configuration[0] : pkgj.contributes.configuration).properties;
    const src = fs.readFileSync(path.join(ai, 'src', 'settings.js'), 'utf8');
    const keys = [...src.match(/const KEYS = \{([\s\S]*?)\n\};/)[1].matchAll(/^\s*'?([\w.]+)'?:/gm)].map((m) => m[1]);
    const missing = keys.filter((k) => !props['glazecode.' + k]);
    expect(keys.length > 15 && !missing.length, 'settings: every setting on the page exists' + (missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''));
    const page = fs.readFileSync(path.join(ai, 'media', 'settings.js'), 'utf8');
    const used = [...page.matchAll(/key: '([\w.]+)'/g)].map((m) => m[1]);
    expect(used.every((k) => keys.includes(k)), 'settings: page only writes allowed settings');
    for (const k of Object.keys(props)) {
      const enumOk = !props[k].enum || props[k].enum.includes(props[k].default);
      if (!enumOk) bad('settings: default of ' + k + ' is not one of its options');
    }
    ok('settings: defaults match their options');
  }

  // ---------- local AI setup: hardware rating and a fake Ollama ----------
  const expect = (c, m) => (c ? ok(m) : bad(m));
  {
    console.log('\nLocal AI setup');
    const http = require('http');
    const pulls = [];
    const fake = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.13.0' }));
        if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:1.5b', size: 986000000 }] }));
        if (req.url === '/api/pull') {
          pulls.push(JSON.parse(body).model);
          res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n');
          res.write(JSON.stringify({ status: 'pulling', digest: 'sha256:a', total: 1000, completed: 400 }) + '\n');
          res.write(JSON.stringify({ status: 'pulling', digest: 'sha256:b', total: 1000, completed: 1000 }) + '\n');
          return res.end(JSON.stringify({ status: 'success' }) + '\n');
        }
        if (req.url === '/api/create') { res.statusCode = 400; return res.end('{"error":"unknown"}'); }
        res.statusCode = 404; res.end();
      });
    });
    await new Promise((r) => fake.listen(0, '127.0.0.1', r));
    process.env.GLAZECODE_TEST_OLLAMA = `http://127.0.0.1:${fake.address().port}`;
    delete require.cache[require.resolve('../ai/src/localai')];
    const L = require('../ai/src/localai');
    try {
      expect(L.gpuKind('NVIDIA GeForce RTX 3060') === 'nvidia' && L.gpuKind('AMD Radeon RX 7800 XT') === 'amd', 'gpu: RTX and RX 7000 count as AI-capable');
      expect(L.gpuKind('Radeon RX 570 Series') === 'unsupported' && L.gpuKind('Intel(R) UHD Graphics 620') === 'integrated', 'gpu: RX 570 and Intel UHD are not used for AI');
      const hw = (ram, cores, vram, disk = 200) => ({ ram, cores, gpu: vram ? { name: 'GPU', vram } : null, disk });
      const strong = L.recommend(hw(32, 16, 12));
      expect(strong.verdict === 'strong' && strong.recommended === 'qwen2.5-coder:14b' && strong.autocomplete, 'rating: 12 GB graphics card gets the 14B model, autocomplete on');
      const basic = L.recommend(hw(32, 16, 0));
      expect(basic.verdict === 'basic' && basic.recommended === 'qwen2.5-coder:3b' && !basic.autocomplete, 'rating: no usable graphics card gets 3B and an honest "basic" verdict');
      const weak = L.recommend(hw(4, 4, 0));
      expect(weak.verdict === 'weak' && weak.recommended === null && weak.models.every((m) => m.rating === 'toobig'), 'rating: a 4 GB PC is told the truth, no local model');
      const full = L.recommend(hw(32, 16, 24, 6));
      expect(full.models.find((m) => m.id === 'qwen2.5-coder:7b').rating === 'nodisk' && full.recommended === 'qwen2.5-coder:3b', 'rating: models that do not fit on the disk are not offered');
      // Apple Silicon: the graphics use part of the shared memory, and a model never sits half in it
      const mac = (ram) => L.recommend({ ram, cores: 10, gpu: { name: 'Apple M2 graphics', vram: L.appleGpuMemory(ram), shared: true }, disk: 200 });
      const picks = [8, 16, 24, 32, 48].map((r) => mac(r).recommended);
      expect(picks.join() === 'qwen2.5-coder:3b,qwen2.5-coder:7b,qwen2.5-coder:14b,qwen2.5-coder:14b,qwen2.5-coder:32b' && mac(16).verdict === 'strong',
        `rating: Apple Silicon Macs get 3B at 8 GB, 7B at 16, 14B at 24 and 32, 32B at 48 (got ${picks.join()})`);
      expect(mac(16).models.find((m) => m.id === 'qwen2.5-coder:14b').rating === 'toobig', 'rating: on a 16 GB Mac, 14B is too big rather than "partly on the graphics card"');
      const st = await L.status();
      expect(st.running && st.version === '0.13.0' && st.models[0].id === 'qwen2.5-coder:1.5b', 'ollama: status reads version and downloaded models');
      const seen = [];
      await L.pull('qwen2.5-coder:3b', (p) => seen.push(p));
      const last = seen[seen.length - 1];
      expect(pulls[0] === 'qwen2.5-coder:3b' && last.done === 2000 && last.total === 2000, 'ollama: pull adds up progress over all layers');
      expect(await L.tune('qwen2.5-coder:3b', 8192) === 'qwen2.5-coder:3b', 'ollama: older Ollama without create falls back to the plain model');
      const cs = L.connectSettings('m', basic);
      expect(cs.baseUrl.endsWith('/v1') && cs.apiType === 'openai' && cs['autocomplete.enabled'] === false, 'connect: settings point at Ollama, autocomplete off on slow PCs');
      expect(L.CLOUD.every((p) => /^https:\/\//.test(p.baseUrl) && /^https:\/\//.test(p.keyUrl)), 'cloud: every provider uses https');
      expect(L.sortModels(L.CLOUD.find((p) => p.id === 'anthropic'), ['claude-haiku', 'claude-opus-x', 'claude-sonnet-x'])[0] === 'claude-sonnet-x', 'cloud: suggested model comes first');
      const settingsSrc = fs.readFileSync(path.join(__dirname, '..', 'ai', 'src', 'settings.js'), 'utf8');
      expect(/listModels\(p\.apiType, p\.baseUrl, key\.trim\(\), \{\}\)/.test(settingsSrc) && /dropExtraHeaders/.test(settingsSrc), 'cloud: old server headers are never sent to a new provider');
      if (process.platform === 'win32') {
        const ds = await L.drives();
        expect(ds.length > 0 && ds.every((d) => /^[A-Z]:\\$/.test(d.root) && d.free >= 0 && d.size >= d.free), 'models folder: drives are listed with their free space');
        const cur = await L.modelsDir();
        let refused = '';
        try { await L.moveModels(path.join(cur, 'inside')); } catch (e) { refused = e.message; }
        expect(/not inside/.test(refused), 'models folder: a folder inside the current one is refused before Ollama is touched');
        const hwNow = await L.detect();
        expect(typeof hwNow.modelsDir === 'string' && hwNow.disk != null, 'models folder: free space is measured where the models are kept');
      }
      expect(/OLLAMA_MODELS: await modelsDir\(\)/.test(fs.readFileSync(path.join(__dirname, '..', 'ai', 'src', 'localai.js'), 'utf8')), 'models folder: Ollama is started with the chosen folder');
    } catch (e) {
      bad(`unexpected: ${e.stack}`);
    } finally {
      fake.close();
      delete process.env.GLAZECODE_TEST_OLLAMA;
    }
  }

  // ---------- GitHub panel, against a small in-memory GitHub ----------
  {
    console.log('\nGitHub');
    const http = require('http');
    const os = require('os');
    const crypto = require('crypto');
    const git = { blobs: new Map(), trees: new Map(), commits: new Map(), repos: new Map(), refs: new Map() };
    const hash = (s) => crypto.createHash('sha1').update(s).digest('hex');
    const blobSha = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
    const commitOf = (key, files, message, parents) => {
      const tsha = hash(JSON.stringify([...files].sort()));
      git.trees.set(tsha, new Map(files));
      const csha = hash(tsha + message + parents.join());
      git.commits.set(csha, { tree: tsha, message, parents });
      git.refs.set(key, csha);
      return csha;
    };
    const fakeGh = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const j = body ? JSON.parse(body) : {};
        const send = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
        if (req.headers.authorization !== 'Bearer test-token') return send(401, { message: 'Bad credentials' });
        const u = new URL(req.url, 'http://x');
        if (u.pathname === '/user') return send(200, { login: 'tester', name: 'Test User', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' });
        if (u.pathname === '/user/repos' && req.method === 'POST') {
          const key = `tester/${j.name}`;
          if (git.repos.has(key)) return send(422, { message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] });
          git.repos.set(key, { name: j.name, full_name: key, owner: { login: 'tester' }, private: j.private, default_branch: 'main', html_url: `https://github.com/${key}` });
          if (j.auto_init) { const b = Buffer.from('# ' + j.name + '\n'); git.blobs.set(blobSha(b), b); commitOf(key, [['README.md', blobSha(b)]], 'Initial commit', []); }
          return send(201, git.repos.get(key));
        }
        const m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)(\/.*)?$/);
        if (!m || !git.repos.has(m[1])) return send(404, { message: 'Not Found' });
        const key = m[1]; const rest = m[2] || '';
        if (!rest) return send(200, git.repos.get(key));
        if (rest === '/git/ref/heads/main') return git.refs.has(key) ? send(200, { object: { sha: git.refs.get(key) } }) : send(409, { message: 'Git Repository is empty.' });
        if (rest.startsWith('/git/commits/') && req.method === 'GET') { const c = git.commits.get(rest.slice(13)); return send(200, { sha: rest.slice(13), tree: { sha: c.tree } }); }
        if (rest.startsWith('/git/trees/')) { const t = git.trees.get(rest.slice(11)); return send(200, { tree: [...t].map(([p, sha]) => ({ path: p, type: 'blob', sha })), truncated: false }); }
        if (rest === '/git/blobs') { const b = Buffer.from(j.content, 'base64'); git.blobs.set(blobSha(b), b); return send(201, { sha: blobSha(b) }); }
        if (rest === '/git/trees') {
          const t = new Map(j.base_tree ? git.trees.get(j.base_tree) : []);
          for (const e of j.tree) { if (e.sha === null) t.delete(e.path); else t.set(e.path, e.sha); }
          const tsha = hash(JSON.stringify([...t].sort())); git.trees.set(tsha, t);
          return send(201, { sha: tsha });
        }
        if (rest === '/git/commits') { const csha = hash(j.tree + j.message + j.parents.join()); git.commits.set(csha, { tree: j.tree, message: j.message, parents: j.parents }); return send(201, { sha: csha, html_url: `https://github.com/${key}/commit/${csha}` }); }
        if (rest === '/git/refs/heads/main' && req.method === 'PATCH') { git.refs.set(key, j.sha); return send(200, {}); }
        if (rest.startsWith('/commits')) { const out = []; for (let c = git.refs.get(key); c; c = git.commits.get(c).parents[0]) out.push({ sha: c, html_url: '', commit: { message: git.commits.get(c).message, author: { date: new Date().toISOString() } } }); return send(200, out.slice(0, 5)); }
        if (rest.startsWith('/contents/') && req.method === 'PUT') { const b = Buffer.from(j.content, 'base64'); git.blobs.set(blobSha(b), b); commitOf(key, [[decodeURIComponent(rest.slice(10)), blobSha(b)]], j.message, []); return send(201, {}); }
        send(404, { message: 'Not Found' });
      });
    });
    await new Promise((r) => fakeGh.listen(0, '127.0.0.1', r));
    process.env.GLAZECODE_TEST_GITHUB = `http://127.0.0.1:${fakeGh.address().port}`;
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-gh-'));
    try {
      const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true }); fs.writeFileSync(path.join(proj, rel), text); };
      put('index.html', '<h1>Hi</h1>\n'); put('style.css', 'body{}\n'); put('.env', 'SECRET=1\n'); put('node_modules/x/index.js', 'x'); put('dist/app.js', 'built'); put('.gitignore', 'dist/\n*.tmp\n'); put('notes.tmp', 'scratch'); put('src/app.js', 'app');
      const disp = { dispose() {} };
      const anyFn = () => new Proxy(function () { return disp; }, { get: (f, fk) => (fk === 'prototype' ? {} : anyFn()) });
      const wrap = (o) => new Proxy(o, { get: (t2, k) => (k in t2 ? (t2[k] && typeof t2[k] === 'object' && !Array.isArray(t2[k]) ? wrap(t2[k]) : t2[k]) : anyFn()) });
      const loose = wrap({ ...vscodeStub, authentication: { getSession: async () => null } });
      Module._load = function (req, ...rest) { return req === 'vscode' ? loose : origLoad.call(this, req, ...rest); };
      delete require.cache[require.resolve('../ai/src/github')];
      const gh = require('../ai/src/github');
      Module._load = function (req, ...rest) { return req === 'vscode' ? vscodeStub : origLoad.call(this, req, ...rest); };
      expect(gh.blobSha(Buffer.from('hello\n')) === 'ce013625030ba8dba906f756967f9e9ca394464a', 'github: file ids match Git\'s');
      const local = gh.localFiles(proj);
      const names = [...local.files.keys()].sort().join(',');
      expect(names === '.gitignore,index.html,src/app.js,style.css', `github: uploads only project files (got ${names})`);
      expect(local.skipped.some((x) => x.rel === '.env' && x.why === 'secret'), 'github: .env is never uploaded, and the panel says so');
      const ig = gh.ignoreTest(proj);
      expect(ig('dist', true) && ig('a/b.tmp', false) && !ig('src/app.js', false), 'github: .gitignore patterns are respected');
      expect(gh.slug('Zahnarzt Müller – Website!') === 'Zahnarzt-Muller-Website', 'github: repository names are made safe');

      const mem = new Map();
      const store = new Map([['glazecode.githubToken', 'test-token']]);
      const ctx = { globalState: { get: (k, d) => (mem.has(k) ? mem.get(k) : d), update: async (k, v) => mem.set(k, v) }, secrets: { get: async (k) => store.get(k), store: async (k, v) => store.set(k, v), delete: async (k) => store.delete(k) }, subscriptions: [], extensionUri: {} };
      const view = new gh.GitHubView(ctx, () => proj);
      const posts = [];
      view.view = { webview: { postMessage: (m) => posts.push(m) } };
      view.post = (m) => posts.push(m);
      await view.refresh();
      const s0 = posts.filter((p) => p.type === 'state').pop();
      expect(s0 && s0.signedIn && s0.user.login === 'tester' && !s0.link && s0.suggestedName === path.basename(proj), 'github: signed in, project not published yet');
      await view.onMessage({ type: 'publish', name: 'my site', isPrivate: true });
      const files = () => [...git.trees.get(git.commits.get(git.refs.get('tester/my-site')).tree).keys()].sort().join(',');
      expect(files() === '.gitignore,index.html,src/app.js,style.css', `github: publish uploads the project and replaces the starter README (got ${files()})`);
      expect(git.repos.get('tester/my-site').private === true && posts.some((p) => p.type === 'done'), 'github: publish creates a private repository');
      let st = posts.filter((p) => p.type === 'state').pop();
      expect(st.link && st.changes.length === 0, 'github: right after publishing nothing is left to push');

      put('style.css', 'body{color:red}\n'); put('about.html', '<p>about</p>'); fs.rmSync(path.join(proj, 'src/app.js'));
      await view.refresh();
      st = posts.filter((p) => p.type === 'state').pop();
      expect(st.changes.map((c) => c.kind + c.path).join(' ') === 'Aabout.html Dsrc/app.js Mstyle.css', 'github: added, changed and deleted files are listed');
      await view.onMessage({ type: 'push', message: 'Make it red' });
      const head = git.commits.get(git.refs.get('tester/my-site'));
      expect(head.message === 'Make it red' && files() === '.gitignore,about.html,index.html,style.css', 'github: push uploads exactly those changes');
      st = posts.filter((p) => p.type === 'state').pop();
      expect(st.changes.length === 0 && st.history[0].message === 'Make it red', 'github: after pushing, everything is on GitHub and the push shows in the history');

      await view.onMessage({ type: 'publish', name: 'my site' });
      expect(posts.some((p) => p.type === 'error' && /already have a repository/.test(p.text)), 'github: a taken name gives a clear message');
      expect(gh.defaultMessage([{ kind: 'A' }, { kind: 'M' }, { kind: 'M' }]) === 'Add 1, update 2 files', 'github: a sensible message when none is typed');
      store.set('glazecode.githubToken', 'wrong');
      view.me = null;
      await view.refresh();
      st = posts.filter((p) => p.type === 'state').pop();
      expect(!st.signedIn && !store.has('glazecode.githubToken'), 'github: a refused token signs out instead of failing over and over');
    } catch (e) {
      bad(`unexpected: ${e.stack}`);
    } finally {
      fakeGh.close();
      delete process.env.GLAZECODE_TEST_GITHUB;
      fs.rmSync(proj, { recursive: true, force: true });
    }
  }

  {
    console.log('\nExtensions');
    vscodeStub.Disposable = vscodeStub.Disposable || class { constructor(f) { this.dispose = f; } };
    const ext = require('../ai/src/extensions');
    const extapi = require('../ai/src/extapi');
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'gzext-'));
    try {
      const files = ext.starter('Website Helper', 'alex');
      for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t);
      const pkg = JSON.parse(files['package.json']);
      expect(pkg.name === 'website-helper' && pkg.extensionDependencies.includes('glazecode.glazecode-ai') && pkg.keywords.includes('glazecode'), 'extensions: the starter depends on Glazecode and can be found by its keyword');
      expect(require('vm').Script && (() => { try { new (require('vm').Script)(files['extension.js']); return true; } catch { return false; } })(), 'extensions: the starter code is valid JavaScript');
      const { file } = ext.packVsix(dir);
      expect(ext.crc32(Buffer.from('123456789')) === 0xcbf43926, 'extensions: zip checksums are right');
      // read the zip back with the system's own unzip (PowerShell's .NET zip reader)
      const out = path.join(dir, 'unzipped');
      const r = require('child_process').spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -A System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory('${file}', '${out}')`], { encoding: 'utf8' });
      expect(r.status === 0 && fs.readFileSync(path.join(out, 'extension', 'extension.js'), 'utf8') === files['extension.js'] && /PackageManifest/.test(fs.readFileSync(path.join(out, 'extension.vsixmanifest'), 'utf8')), 'extensions: the .vsix opens with a standard zip reader and holds the files and manifest');
      expect(!fs.readFileSync(file).includes('unzipped'), 'extensions: the package leaves out old packages and folders it should not hold');
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, publisher: '' }));
      let msg = '';
      try { ext.packVsix(dir); } catch (e) { msg = e.message; }
      expect(/publisher/.test(msg), 'extensions: a missing publisher is explained before packing');

      const api = extapi.create({ prefill() {}, send() {}, root: () => null });
      const d1 = api.registerAgent({ name: 'Docs writer', instructions: 'Write docs.', mode: 'ask', from: 'Docs Pack' });
      const d2 = api.registerCommand({ name: 'summary', description: 'Summarize', run: (a) => `Summarize ${a}` });
      let refused = false;
      try { api.registerCommand({ name: 'compact', run() {} }); } catch { refused = true; }
      expect(extapi.agents().some((a) => a.name === 'Docs writer' && a.mode === 'ask') && extapi.command('summary') && refused, 'extensions: agents and /commands can be added, built-in commands cannot be replaced');
      const { ChatViewProvider } = require('../ai/src/chat');
      const chat = new ChatViewProvider({ globalState: { get: () => undefined, update: async () => {} }, subscriptions: [], extensionUri: {}, workspaceState: { get: () => undefined, update: async () => {} } });
      const sent = [];
      chat.post = () => {}; chat.root = () => null; chat.save = () => {};
      const realSend = chat.send.bind(chat);
      chat.send = async (t) => { if (t.startsWith('/')) return realSend(t); sent.push(t); };
      await chat.send('/summary the header');
      expect(sent[0] === 'Summarize the header', 'extensions: a /command from an extension runs and its text goes to the chat');
      d1.dispose(); d2.dispose();
      expect(!extapi.agents().length && !extapi.command('summary'), 'extensions: turning an extension off removes its agents and commands');
    } catch (e) {
      bad(`unexpected: ${e.stack}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  await checkAgentWork();
  await checkSmartWork();

  console.log(failed ? `\n${failed} problem(s) found` : '\nAll checks passed');
  process.exit(failed ? 1 : 0);
})();

// ---------- small edits, plans for existing projects, and proof by the project's own tests ----------
async function checkAgentWork() {
  console.log('Agent in an existing project');
  const os = require('os');
  const E = require(path.join(ai, 'src', 'edits.js'));
  const F = require(path.join(ai, 'src', 'files.js'));
  const P = require(path.join(ai, 'src', 'plan.js'));
  const L = require(path.join(ai, 'src', 'langs.js'));
  const proof = require(path.join(ai, 'src', 'proof.js'));
  const expect = (yes, m) => (yes ? ok(m) : bad(m));
  const change = (s, r) => `<<<<<<< SEARCH\n${s}\n=======\n${r}\n>>>>>>> REPLACE`;
  const code = 'function a() {\n    if (x) {\n        go();\n    }\n}\n\nfunction b() {\n    go();\n}\n';
  const run = (s, r, text = code) => E.apply(text, E.hunks(change(s, r)));
  const shifted = run('if (x) {\n    go();\n}', 'if (y) {\n    run();\n}');
  const twice = run('go();', 'no();');
  const missing = run('function b() {\n    nope();\n}', 'x');
  const crlf = run('function b() {', 'function c() {', code.replace(/\n/g, '\r\n'));
  const numbered = run('    7  function b() {\n    8      go();', '    7  function b() {\n    8      $& went();');
  expect(shifted.text.includes('    if (y) {\n        run();\n    }'), 'edits: lines copied with other indentation still fit, and the new ones are moved over');
  expect(twice.failed.length === 1 && /2 times/.test(twice.failed[0].why) && twice.text === code, 'edits: lines that fit two places change nothing');
  expect(missing.text === code && /function b/.test(missing.failed[0].near) && /7  function b/.test(E.explain([{ path: 'a.js', ...missing.failed[0] }])), 'edits: lines that are not there change nothing, and the model is shown what is');
  expect(crlf.text.includes('function c() {\r\n') && !/[^\r]\n/.test(crlf.text), 'edits: Windows line endings stay');
  expect(numbered.text.includes('function b() {\n    $& went();'), 'edits: copied line numbers are not taken for code');
  const inside = E.apply("exports.greet = (n) => 'hi ' + n;\nconst b = 1; // one\n", E.hunks(`${change("(n) => 'hi ' + n", "(n) => 'yo ' + n")}\n${change('const b = 1;', 'const b = 1; // one')}`));
  expect(inside.text === "exports.greet = (n) => 'yo ' + n;\nconst b = 1; // one\n" && !inside.failed.length, 'edits: a part of one line is enough when it is there only once');
  expect(E.append('a\nconst longer = 1;\nb();\n', 'const longer = 1;\nb();\nc();') === 'a\nconst longer = 1;\nb();\nc();', 'edits: going on with a cut-off file drops the lines that were repeated');
  const md = `Hi.\n\`\`\`edit README.md\n${change('```bash\nold\n```', '```bash\nnew\n```')}\n\`\`\`\nbye`;
  expect(!/SEARCH|old/.test(F.withoutWrittenFiles(md)) && /bye/.test(F.withoutWrittenFiles(md)) && !F.extractFiles(md).length, 'edits: an edit is never mistaken for a whole file, and older ones leave the context');

  const steps = P.parseSteps('1. Add pow() to src/calc.js | done when: pow(2, 3) is 8\n2. **Test it**\n   Done when: npm test passes');
  expect(steps.length === 2 && steps[0].check === 'pow(2, 3) is 8' && steps[1].text === 'Test it' && steps[1].check === 'npm test passes' && /It is done when: pow/.test(P.stepPrompt('x', ['a', 'b'], 0, steps[0].check)), 'plan: steps carry how to see that they are done');
  const big = ['add user accounts with login, a database and password reset', 'add a light theme to the app', 'add multiplayer to the game'];
  const small = ['fix the header on the page', 'make the header blue please', 'add a comma after the name'];
  expect(big.every((t) => P.needsPlan(t, { projectFiles: 12 })) && !small.some((t) => P.needsPlan(t, { projectFiles: 12 })), 'plan: big changes to an existing project are planned, small ones are not');
  const programs = ['build a page replacement simulator', 'build a crm for my shop', 'make a chess engine', 'make a game store inventory tool'];
  expect(!programs.some((t) => P.isWebsite(t)) && P.isWebsite('a website for my plugin shop') && P.isWebsite('i want a dog shop') && /First decide what kind of project/.test(F.fileRules(true)), 'plan: a simulator, engine or crm is no website, and the model decides what a project needs');

  const own = F.listProject(root, 300);
  expect((L.fromFiles(own) || {}).id === 'other' && (proof.command(root, own) || {}).cmd === 'npm run check', 'projects: Glazecode knows its own code is no website, and finds its self-test');
  const shown = F.projectSnapshot(root, 26000, null, 'fix the updater so it retries a failed download').text;
  expect(/ai\/src\/updater\.js has \d+ lines|```js ai\/src\/updater\.js/.test(shown), 'projects: "the updater" brings updater.js along');

  // the whole way, with the real chat engine and a scripted model: read, plan, a wrong edit, a cut-off file, a failing test, the fix
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-work-'));
  const f = '```';
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "calc", "scripts": { "test": "node test.js" } }\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Calc\n');
  fs.writeFileSync(path.join(dir, 'src', 'calc.js'), 'const add = (a, b) => a + b;\n\nmodule.exports = { add };\n');
  fs.writeFileSync(path.join(dir, 'test.js'), "const c = require('./src/calc');\nif (c.add(1, 2) !== 3) throw new Error('add');\n");
  const table = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `  ${from + i}: 'number ${from + i}',`).join('\n');
  const answers = [
    'READ src/calc.js',
    '1. Add pow() to src/calc.js | done when: pow(2, 3) is 8\n2. Add the names table and test both | done when: npm test passes',
    `Adding pow.\n${f}edit src/calc.js\n${change('function add() {}', 'x')}\n${f}`,
    `Again.\n${f}edit src/calc.js\n${change('module.exports = { add };', 'const pow = (a, b) => a * b;\n\nmodule.exports = { add, pow };')}\n${f}`,
    { text: `The table.\n${f}js src/names.js\nmodule.exports = {\n${table(1, 60)}\n  61: 'num`, cut: true },
    `${f}append src/names.js\n  60: 'number 60',\n${table(61, 80)}\n};\n${f}\n${f}edit test.js\n${change("if (c.add(1, 2) !== 3) throw new Error('add');", "if (c.add(1, 2) !== 3) throw new Error('add');\nif (c.pow(2, 3) !== 8) throw new Error('pow');\nif (require('./src/names')[80] !== 'number 80') throw new Error('names');")}\n${f}`,
    `pow multiplied.\n${f}edit src/calc.js\n${change('a * b', 'a ** b')}\n${f}`,
    `pow multiplied.\n${f}edit src/calc.js\n${change('const pow = (a, b) => a * b;', 'const pow = (a, b) => a ** b;')}\n${f}`,
  ];
  const file = path.join(os.tmpdir(), `${path.basename(dir)}.json`);
  fs.writeFileSync(file, JSON.stringify(answers));
  const r = await new Promise((res) => require('child_process').execFile(process.execPath, [path.join(__dirname, 'agent-run.js'), dir, 'add a pow command, a table with the names of numbers and tests', '--script', file], { timeout: 90000 }, (e, out, err) => res({ code: e ? e.code || 1 : 0, out: `${out}${err}` })));
  const calc = fs.readFileSync(path.join(dir, 'src', 'calc.js'), 'utf8');
  const names = fs.existsSync(path.join(dir, 'src', 'names.js')) ? fs.readFileSync(path.join(dir, 'src', 'names.js'), 'utf8') : '';
  r.code === 0 && /did not fit src\/calc\.js/.test(r.out) && /npm test \(exit code 1\)/.test(r.out) && /It works: npm test passed/.test(r.out) && /plan done/.test(r.out)
    && calc.includes('a ** b') && calc.includes('const add = (a, b) => a + b;') && (names.match(/number 60/g) || []).length === 1 && names.trimEnd().endsWith('};')
    ? ok('agent: reads, plans, repairs a wrong edit, goes on with a cut-off file, sees the test fail, fixes the cause and proves it') : bad(`agent work:\n${r.out}\n${calc}\n${names.slice(-300)}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(file, { force: true });
}

/** Understanding a weak request, package documentation, memory, pictures, restore points and looking at the result. */
async function checkSmartWork() {
  console.log('Understanding, knowledge and proof');
  const os = require('os');
  const cp = require('child_process');
  const src = (f) => require(path.join(ai, 'src', f));
  const expect = (yes, m) => (yes ? ok(m) : bad(m));
  const P = src('plan.js');
  const M = src('modelinfo.js');
  const D = src('docs.js');
  const R = src('restore.js');
  const mem = src('memory.js');
  const proof = src('proof.js');
  const pr = src('providers.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-smart-'));
  const put = (dir, f, t) => { const p = path.join(tmp, dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };

  const weak = ['make it better', 'it doesnt work', 'pls fix it', 'make this look nicer', 'urob to krajšie'];
  expect(weak.every((t) => P.needsPlan(t, { projectFiles: 9 })) && !['fix the header on the page', 'fix it in src/a.js', 'why is it broken?'].some((t) => P.needsPlan(t, { projectFiles: 9 })) && P.needsPlan('make a game', { projectFiles: 0 }), 'brief: a weak request is thought about first, a clear one is just done');
  const b = P.splitBrief('**Brief:**\n- A todo app for one person\n- Keeps its list after a restart\n\nSteps:\n1. Make the list | done when: an item shows\n2. Save it');
  expect(b.brief.length === 2 && P.parseSteps(b.rest).length === 2 && P.splitBrief('1. a step\n2. more').brief.length === 0 && P.parseSteps(P.splitBrief('1. one thing\n2. more things').rest).length === 2, 'brief: what was understood is kept apart from the steps');
  const q = P.parseAsk('ASK Who is it for? | only me | customers');
  expect(q.length === 1 && q[0].options[1] === 'customers' && !P.parseAsk('Do not ask him.').length && /ASK/.test(P.understand(true)) && !/ASK/.test(P.understand(false)), 'brief: the AI can ask first, and not twice');

  M.forget();
  M.learn('http://x/v1', { id: 'big', context_length: 64000, architecture: { input_modalities: ['text', 'image'] } });
  M.learn('http://x/v1', { id: 'small', max_model_len: 8192 });
  const fits = M.room('http://x/v1', 'big') > M.room('http://x/v1', 'small') * 4 && M.room('http://x/v1', 'small') < 8192 * 3;
  const before = M.room('http://x/v1', 'big');
  expect(fits && M.of('http://x/v1', 'big').sees === true && M.shrink('http://x/v1', 'big') && M.room('http://x/v1', 'big') < before && M.tooLong({ status: 400, message: "This model's maximum context length is 8192 tokens" }) && !M.tooLong({ status: 400, message: 'bad json' }), 'context: as much of the project as the model can read, and less after "too long"');
  M.forget();

  const pic = 'data:image/png;base64,iVBORw0KGgo=';
  const said = [{ role: 'user', content: 'look', images: [pic] }];
  expect(pr.wire('openai', said)[0].content[1].image_url.url === pic && pr.wire('anthropic', said)[0].content[0].source.data === 'iVBORw0KGgo=' && pr.wire('chatgpt', said)[0].content[1].type === 'input_image' && pr.wire('openai', [{ role: 'user', content: 'x' }])[0].content === 'x', 'pictures: each kind of server gets them its own way');

  put('docs', 'package.json', '{ "dependencies": { "dates": "^2" } }');
  put('docs', 'node_modules/dates/package.json', '{ "version": "2.4.1", "types": "index.d.ts" }');
  put('docs', 'node_modules/dates/index.d.ts', '/** Adds days to a date. */\nexport declare function addDays(\n  date: Date,\n  amount: number,\n): Date;\nexport declare function format(d: Date): string;\n');
  put('docs', 'node_modules/dates/README.md', '# dates\n\n## addDays\nGive it a date.\n\n## format\nMakes text.\n');
  const dd = path.join(tmp, 'docs');
  const found = D.find(dd, 'dates', 'addDays');
  expect(/dates 2\.4\.1/.test(found) && /amount: number/.test(found) && /Give it a date/.test(found) && !/Makes text/.test(found) && /dates 2\.4\.1/.test(D.prompt(dd)) && D.find(dd, '../..', 'x') === '', 'docs: what the installed version says about a topic');
  expect(/addDays/.test(D.forErrors(dd, ["The requested module '/node_modules/.vite/deps/dates.js?v=1' does not provide an export named 'addDay'"])), 'docs: an invented import brings what the package really has');
  const nothing = await D.lookUp(dd, [{ type: 'docs', what: 'left-pad pad' }], 5000, false);
  expect(/isn't installed/.test(nothing.text), 'docs: nothing is looked up online unless that is turned on');

  const told = mem.parse('Done.\n```remember\n- Prices are always in euro\n- api_key = abc123\n```');
  const added = mem.add(dd, told);
  expect(added.length === 1 && !mem.add(dd, ['prices are always in Euro.']).length && /Prices are always in euro/.test(mem.prompt(dd)), 'memory: facts are kept once, keys never');

  R.init(path.join(tmp, 'store'));
  const rp = path.join(tmp, 'rp');
  put('rp', 'a.txt', 'one');
  const first = R.begin(rp, 'first');
  R.keep(first, 'a.txt'); put('rp', 'a.txt', 'two');
  const second = R.begin(rp, 'second');
  R.keep(second, 'a.txt'); R.keep(second, 'new.txt'); put('rp', 'a.txt', 'three'); put('rp', 'new.txt', 'x');
  R.keep(second, 'a.txt');
  const t1 = R.target(rp, first.id);
  const t2 = R.target(rp, second.id);
  expect(R.list(rp).map((p) => p.text).join() === 'second,first' && t1.get('a.txt').toString() === 'one' && t1.get('new.txt') === null && t2.get('a.txt').toString() === 'two', 'restore points: on disk, newest first, each one knows how every file was');

  expect(proof.started({ code: null, timedOut: true, out: '' }) && proof.started({ code: 1, out: 'EOFError: EOF when reading a line' }) && !proof.started({ code: 1, out: 'TypeError: x is not a function' }) && !proof.started({ skipped: true }), 'proof: a program that keeps running or waits for input has started, a crash has not');

  // the whole way: a weak request, a question, the better request, an error only a browser sees, pictures, memory
  const f = '```';
  const change = (a, c) => `<<<<<<< SEARCH\n${a}\n=======\n${c}\n>>>>>>> REPLACE`;
  const runIt = (dir, request, script, extra = []) => {
    const file = path.join(tmp, `${dir}.json`);
    const asked = path.join(tmp, `${dir}.asked.json`);
    fs.writeFileSync(file, JSON.stringify(script));
    return new Promise((res) => cp.execFile(process.execPath, [path.join(__dirname, 'agent-run.js'), path.join(tmp, dir), request, '--script', file, ...extra], { timeout: 120000, env: { ...process.env, GLAZECODE_ASKED: asked } }, (e, out, err) => res({ code: e ? e.code || 1 : 0, out: `${out}${err}`, asked: fs.existsSync(asked) ? JSON.parse(fs.readFileSync(asked, 'utf8')) : [] })));
  };
  put('page', 'index.html', '<!doctype html><html lang="en"><head><title>Score</title><link rel="stylesheet" href="style.css"></head><body>\n<h1>Score</h1>\n</body></html>\n');
  put('page', 'style.css', 'h1 { color: #333; }\n');
  put('page', 'README.md', '# Score\n');
  const r = await runIt('page', 'make it better', { model: { context_length: 32000, architecture: { input_modalities: ['text', 'image'] } }, answers: [
    'ASK Who will use it? | my friends | customers',
    'Brief:\n- A score page for friends\n- It shows the points\n\nSteps:\n1. Show the points | done when: 42 points are on the page',
    `Now it shows the points.\n${f}edit index.html\n${change('<h1>Score</h1>', '<h1>Score</h1>\n<p id="p">…</p>\n<script>p.textContent = points() + " points";</script>')}\n${f}\n${f}remember\n- The page is for friends, so keep it playful\n${f}`,
    `points was missing.\n${f}edit index.html\n${change('<script>p.', '<script>const points = () => 42; p.')}\n${f}`,
    'The page looks fine.',
  ] }, ['--look', '--shots', path.join(tmp, 'shots')]);
  const body = (i) => JSON.stringify(r.asked[i] || '');
  const page = fs.readFileSync(path.join(tmp, 'page', 'index.html'), 'utf8');
  expect(/asks: Who will use it\?/.test(r.out) && /understood: A score page for friends/.test(r.out) && /my friends/.test(body(1)) && /A score page for friends/.test(body(2)), 'agent: "make it better" leads to a question, then to a better request');
  expect(/Remembered for this project: The page is for friends/.test(r.out) && fs.existsSync(path.join(tmp, 'page', '.glazecode', 'memory.md')), 'agent: says what it remembers');
  if (src('eyes.js').browser() && !/could not take a picture/.test(r.out)) {
    expect(/points is not defined/.test(body(3)) && page.includes('const points = () => 42') && /image_url/.test(body(4)) && fs.existsSync(path.join(tmp, 'shots', 'phone.png')) && r.code === 0, `agent: opens the page, repairs an error only a browser sees, and shows the model how it looks${r.code ? `\n${r.out}` : ''}`);
  } else ok('agent: no browser here to look at pages with (skipped)');

  // a program without tests: documentation first, then a trial start that crashes, the fix, and proof that it starts
  put('tool', 'package.json', '{ "name": "tool", "type": "commonjs" }');
  put('tool', 'index.js', "const { greet } = require('./greet');\nconsole.log(greet('you'));\n");
  put('tool', 'greet.js', "exports.greet = (n) => 'hi ' + n;\n");
  put('tool', 'README.md', '# Tool\n');
  const t = await runIt('tool', 'greet people in capital letters', [
    `Capitals.\n${f}edit greet.js\n${change("(n) => 'hi ' + n", "(n) => ('hi ' + n).toUpper()")}\n${f}`,
    `The method is called toUpperCase.\n${f}edit greet.js\n${change('toUpper()', 'toUpperCase()')}\n${f}`,
  ], ['--undo']);
  expect(fs.readFileSync(path.join(tmp, 'tool', 'greet.js'), 'utf8') === "exports.greet = (n) => 'hi ' + n;\n" && /Back to before "greet people/.test(t.out), 'agent: goes back to how the files were before the request');
  expect(/toUpper is not a function/.test(JSON.stringify(t.asked[1] || '')) && /It starts: node index\.js/.test(t.out) && t.code === 0, `agent: without tests it starts the program, and repairs the crash${t.code ? `\n${t.out}` : ''}`);
  // what a small model really wrote on the scoreboard, and what has to come of it
  const A = src('agent.js');
  const C = src('commands.js');
  put('cd', 'sub/a.txt', 'x');
  const inCd = path.join(tmp, 'cd');
  const cds = (...l) => C.inFolder(l.map((cmd) => ({ cmd })), inCd).map((c) => c.cmd).join('; ');
  expect(cds('cd cd', 'node a.js') === 'node a.js' && cds('cd sub', 'npm test', 'cd ..', 'npm run x') === 'cd sub && npm test; npm run x' && cds('cd ../..', 'ls') === 'ls', 'commands: a cd line counts for the ones after it, and one into the project itself is left out');
  expect(A.wantedFiles('a todo list in Node.js, start file is index.js, keep them in todos.json, no app.js please', ['readme.md']).join() === 'index.js' && !A.wantedFiles('rename it in index.js', ['src/index.js']).length && A.inferPath({ info: '', content: 'cd x\nnode index', closed: true, before: 'Built in Node.js:' }) === '', 'agent: the files a request wants, and "Node.js" is none');
  expect(P.precise('add it to src/cart.js') && P.precise('total() is wrong') && !P.precise('make me a nice shop in Node.js') && !P.parseAsk('ASK <question> | <answer>').length && P.parseSteps('1. Who will use it? \n2. Add a list\n3. Save it').length === 2, 'brief: a precise request is never answered with a question, and a question is no step');
  put('shop', 'package.json', '{ "name": "shop", "scripts": { "test": "node test.js" } }\n');
  put('shop', 'cart.js', "exports.total = (n) => n;\n");
  put('shop', 'test.js', "const { total } = require('./cart');\nif (total(5000, {}) !== 5000) throw new Error('wrong total');\nif (total(100, { delivery: true }) !== 590) throw new Error('delivery is missing');\n");
  const sh = await runIt('shop', 'put delivery(sum) into delivery.js: 490 cents, free from 5000 on. total() uses it', [
    `New file.\n${f}edit delivery.js\n${change('// No content', 'exports.delivery = (sum) => (sum >= 5000 ? 0 : 490);')}\n${f}\n${f}edit package.json\n${change('"dependencies": {}', '"dependencies": {}')}\n${f}\n${f}edit cart.js\n${change('exports.total = (n) => n;', "const { delivery } = require('./delivery');\nexports.total = (n, o) => n + (o.delivery ? delivery(n) : 0);")}\n${f}`,
  ]);
  expect(sh.code === 0 && sh.asked.length === 1 && /npm test passed/.test(sh.out), 'agent: a new file written as a change is created, and a change of nothing is no mistake');
  put('shop2', 'package.json', '{ "name": "shop", "scripts": { "test": "node test.js" } }\n');
  put('shop2', 'prices.js', "exports.price = () => 5;\n");
  put('shop2', 'test.js', "if (require('./prices').price() !== 5) throw new Error('no');\n");
  const c2 = await runIt('shop2', 'put the names in catalog.js', [`Done.\n${f}edit catalog.js\nexports.names = [\n  'apple',\n];\n${f}`]);
  expect(c2.code === 0 && /'apple'/.test(fs.existsSync(path.join(tmp, 'shop2', 'catalog.js')) ? fs.readFileSync(path.join(tmp, 'shop2', 'catalog.js'), 'utf8') : ''), 'agent: a complete new file in an edit block is created too');
  put('play', 'notes.txt', 'x');
  const pl = await runIt('play', 'make a tic tac toe game in node with index.js and game.js', [
    'Brief:\n- A game\n\nSteps:\n1. Write the rules\n2. Write the winner\n3. Write the start file\n4. Test the game',
    `${f}js game.js\nmodule.exports = { winner, best };\nfunction winner() {\n  return 'X';\n}\nfunction best() {\n  return 4;\n}\n${f}`,
    `${f}js game.js\nmodule.exports = { winner, best };\nfunction winner() {\n  return 'O';\n}\n${f}\n${f}edit game.js\n${change('not there at all', 'x')}\n${f}`,
    'I can not.\n${f}edit game.js\n'.replace('${f}', f) + `${change('not there at all', 'x')}\n${f}`,
    `${f}edit game.js\n${change('not there at all', 'x')}\n${f}`,
    `${f}js index.js\nconst g = require('./game');\nconsole.log(g.winner(), g.best());\n${f}`,
  ]);
  expect(/Kept best in game\.js/.test(pl.out) && /Going on/.test(pl.out) && fs.existsSync(path.join(tmp, 'play', 'index.js')) && cp.spawnSync(process.execPath, ['index.js'], { cwd: path.join(tmp, 'play'), encoding: 'utf8' }).stdout.trim() === 'O 4', `agent: a step that loses code or does not fit does not ruin the rest of the plan${pl.code === 0 ? '' : `\n${pl.out}`}`);
  put('todo', 'notes.txt', 'x');
  const td = await runIt('todo', 'make a todo list for the command line in node, start file is index.js', [
    `${f}markdown README.md\n# Todo\nBuilt in Node.js.\n${f}\n${f}run\ncd todo\nnode index.js\n${f}`,
    `${f}js index.js\nconsole.log('todo');\n${f}`,
  ]);
  expect(/index\.js is still missing/.test(td.out) && fs.existsSync(path.join(tmp, 'todo', 'index.js')) && !fs.existsSync(path.join(tmp, 'todo', 'Node.js')), 'agent: says plainly which file is still missing, before it runs anything');
  put('circle', 'a.txt', 'x');
  put('circle', 'fails.js', "console.error('it breaks'); process.exit(1);\n");
  const round = `I try it.\n${f}run\nnode fails.js\n${f}`;
  const c3 = await runIt('circle', 'start the thing for me please now', [round, round, round, round, round]);
  expect(c3.asked.length === 3 && /same commands again with the same result/.test(c3.out), 'agent: the same commands with the same result are not run over and over');
  const listOf = ['app.js'];
  expect(proof.examples('"node app.js add milk" adds one and `node app.js list` shows them, not "node app.js rm <name>" or "node x.js go" or "node app.js a && del b"', listOf).join('; ') === 'node app.js add milk; node app.js list' && !proof.examples('start it with "node app.js"', listOf).length, 'proof: the examples in a request are found, without placeholders and shell tricks');
  put('ex', 'notes.txt', 'x');
  put('ex', 'node_modules/keep/index.js', 'x');
  const exs = await runIt('ex', 'write app.js in node: "node app.js add milk" adds one, "node app.js list" shows them', [
    `${f}js app.js\nrequire('readline').createInterface({ input: process.stdin }).on('line', () => {});\n${f}`,
    `${f}js app.js\nconst fs = require('fs');\nconst [cmd, ...words] = process.argv.slice(2);\nconst list = fs.existsSync('list.json') ? JSON.parse(fs.readFileSync('list.json', 'utf8')) : [];\nif (cmd === 'add') { list.push(words.join(' ')); fs.writeFileSync('list.json', JSON.stringify(list)); console.log('Added.'); } else console.log(list.join(', '));\n${f}`,
    'Both do what you asked for.',
  ]);
  const exAsked = exs.asked.map((a) => JSON.stringify(a));
  expect(exAsked.length === 3 && /printed nothing at all/.test(exAsked[1]) && /node app\.js list\\nmilk/.test(exAsked[2]) && !fs.existsSync(path.join(tmp, 'ex', 'list.json')) && fs.existsSync(path.join(tmp, 'ex', 'node_modules', 'keep', 'index.js')), `agent: tries the examples from the request on a copy, and repairs what they show${exAsked.length === 3 ? '' : `\n${exs.out}`}`);
  // which function calls which
  const K = src('calls.js');
  put('calls', 'src/time.js', "function ago(ms) {\n  return Math.round(ms / 3600000) + ' h ago';\n}\nmodule.exports = { ago };\n");
  put('calls', 'src/list.js', "const { ago } = require('./time');\nfunction row(c) {\n  return c.title + ', ' + ago(c.ms);\n}\nmodule.exports = { row };\n");
  put('calls', 'test.js', "const { ago } = require('./src/time');\nif (ago(3600000) !== '1 h ago') throw new Error('no');\n");
  const kRoot = path.join(tmp, 'calls');
  const kList = src('files.js').listProject(kRoot, 50);
  const kAbout = K.about(kRoot, kList, 'a chat from 3 days ago says "72 h ago", it should say 3 days');
  expect(/src\/time\.js:2/.test(kAbout) && /ago is in src\/time\.js:1/.test(kAbout) && /src\/list\.js:3 in row/.test(kAbout) && !K.about(kRoot, kList, 'make it nicer'), 'calls: a text from the screen leads to the function that makes it and to its callers');
  expect(!K.broken(kRoot, kList, kList).length, 'calls: no false alarm when every import fits');
  put('calls', 'src/time.js', "function since(ms) {\n  return ms + '';\n}\nmodule.exports = { since };\n");
  expect(/src\/list\.js:1 takes ago from src\/time\.js/.test(K.broken(kRoot, kList, ['src/time.js']).join()) && !K.broken(kRoot, kList, ['README.md']).length, 'calls: a renamed function that others still use is found');
  expect(!K.broken(path.join(__dirname, '..'), src('files.js').listProject(path.join(__dirname, '..'), 2000), src('files.js').listProject(path.join(__dirname, '..'), 2000)).length, "calls: no false alarm on Glazecode's own code");
  // small models work in another way
  const MI = src('modelinfo.js');
  MI.learn('http://s/v1', { id: 'mystery', meta: { n_params: 3.4e9 } });
  expect(MI.small('', 'qwen2.5-coder:3b') && MI.small('', 'gemma3n:e4b') && MI.small('http://s/v1', 'mystery') && !MI.small('', 'qwen3-coder:30b-a3b') && !MI.small('', 'gpt-5') && !MI.small('', 'qwen2.5-coder:32b-q4_K_M'), 'model: knows which models are small');
  const FR = src('files.js').fileRules;
  expect(/write the whole file again/.test(FR(true, null, true)) && !/write the whole file again/.test(FR(true)) && /<<<<<<< SEARCH/.test(FR(true, null, true)) && /Always the COMPLETE file/.test(FR(true, null, true)), 'files: a small model writes short files whole, others only what changes');
  const clear = 'add delivery: src/delivery.js exports delivery(sum), and total() should include it, and add a test and a line in the README.md';
  expect(P.needsPlan(clear, { projectFiles: 9 }) && !P.needsPlan(clear, { projectFiles: 9, small: true }) && P.needsPlan('make it better', { projectFiles: 9, small: true }) && !P.needsPlan('write app.js in node: "node app.js add milk" adds one, "node app.js list" shows them'), 'plan: a clear request needs no plan with a small model, nor one about a single file');
  // a program that asks instead of reading its arguments, and a model that says it is fine
  put('asks', 'notes.txt', 'x');
  const asksProgram = `${f}js app.js\nconst rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });\nrl.question('Enter command: ', () => rl.close());\n${f}`;
  const asks = await runIt('asks', 'write app.js in node: "node app.js add milk" adds one, "node app.js list" shows them', [
    asksProgram, 'The program works as expected.',
    `${f}js app.js\nconst fs = require('fs');\nconst [cmd, ...words] = process.argv.slice(2);\nif (cmd === 'add') { fs.appendFileSync('items.txt', words.join(' ') + '\\n'); console.log('Added ' + words.join(' ')); }\nelse console.log(fs.existsSync('items.txt') ? fs.readFileSync('items.txt', 'utf8') : 'Nothing here.');\n${f}`, 'Both are right.',
  ]);
  const asksSaid = asks.asked.map((a) => JSON.stringify(a));
  expect(asksSaid.length === 4 && /All 2 commands printed only/.test(asksSaid[1]) && /do it in another way/.test(asksSaid[2]) && !/works as expected/.test(asksSaid[2]) && /Added milk/.test(asksSaid[3]), `agent: examples that all end at a question are a mistake, whatever the model says${asksSaid.length === 4 ? '' : `\n${asks.out}`}`);
  // a failed test: fresh eyes, the test can be wrong too, and a hidden function is pointed out
  put('slip', 'package.json', '{ "name": "slip", "scripts": { "test": "node test.js" } }');
  put('slip', 'src/fee.js', 'function fee(sum) {\n  return 490;\n}\nmodule.exports = { fee };\n');
  put('slip', 'src/cart.js', "const { fee } = require('./fee');\nfunction total(sum, fee) {\n  return sum + (fee ? fee : 0);\n}\nmodule.exports = { total };\n");
  const slipsFound = K.slips(path.join(tmp, 'slip'), ['src/fee.js', 'src/cart.js', 'package.json']);
  expect(slipsFound.length === 2 && /fee never uses "sum"/.test(slipsFound[0]) && /src\/cart\.js:2: the parameter "fee" of total/.test(slipsFound[1]), 'calls: a hidden function and an unused parameter are noticed');
  put('slip', 'test.js', "require('assert').strictEqual(require('./src/cart').total(1), 1);\n");
  const wrong = `${f}js test.js\nrequire('assert').strictEqual(require('./src/cart').total(1), 2);\n${f}`;
  const slip = await runIt('slip', 'write a better test in test.js', [wrong, wrong, wrong, 'x']);
  const slipSaid = slip.asked.map((a) => JSON.stringify(a));
  expect(/a value it expects can be wrong too/.test(slipSaid[1]) && /has the same name as the imported/.test(JSON.stringify(slipsFound)) && /exactly the same error came back/.test(slipSaid[2]) && !/"assistant"/.test(slipSaid[2]), `agent: after the same mistake twice the model looks again without its old answer${slipSaid[2] ? '' : `\n${slip.out}`}`);
  expect(/refuses this command/.test(proof.exampleFaults([{ cmd: 'node a.js add milk', code: 0, out: 'Invalid command.' }]).join()) && !proof.exampleFaults([{ cmd: 'node a.js add milk', code: 0, out: 'Added milk' }]).length, 'proof: "Invalid command" as the answer to an example is a mistake');
  put('again', 'package.json', '{ "name": "again", "scripts": { "test": "node test.js" } }');
  put('again', 'sum.js', 'module.exports = (a, b) => a;\n');
  put('again', 'test.js', "require('assert').strictEqual(require('./sum')(1, 2), 3);\n");
  const badSum = (n) => `${f}js sum.js\nmodule.exports = (a, b) => ${n};\n${f}\n${f}js junk.js\nmodule.exports = ${n};\n${f}`;
  const over = await runIt('again', 'fix the sum in sum.js', [badSum(7), badSum(8), badSum(9), `${f}js sum.js\nmodule.exports = (a, b) => a + b;\n${f}`]);
  const overSaid = JSON.stringify(over.asked[3] || '');
  expect(over.asked.length === 4 && /has been removed/.test(overSaid) && /=> a;/.test(overSaid) && !/=> 9;/.test(overSaid) && !fs.existsSync(path.join(tmp, 'again', 'junk.js')) && /a \+ b/.test(fs.readFileSync(path.join(tmp, 'again', 'sum.js'), 'utf8')), `agent: after three failed checks it takes its work back and starts again${over.asked.length === 4 ? '' : `\n${over.out}`}`);
  put('unused', 'a.js', "const { fee } = require('./fee');\nfunction total(sum, opts) {\n  return sum + opts;\n}\nmodule.exports = { total };\n");
  put('unused', 'b.js', "const { fee } = require('./fee');\nconst n = fee(1);\nmodule.exports = { n };\n");
  const un = K.slips(path.join(tmp, 'unused'), ['a.js', 'b.js'], "+ '50[object Object]'");
  expect(un.length === 2 && /object was joined/.test(un[0]) && /a\.js takes "fee" from another file but never uses it/.test(un[1]), 'calls: an imported function nobody calls and an object used as a number are noticed');
  // a server that starts but falls over at the first request
  const asksFor = proof.server('GET /notes gives a list, POST /notes with {"text":"hi"} adds one, DELETE /notes/<id> removes it, GET /notes/<id> shows one', 'process.env.PORT; s.listen(1)');
  expect(asksFor.asks.map((a) => a.method + a.url + a.body).join(' ') === 'GET/notes POST/notes{"text":"hi"} DELETE/notes/ GET/notes/' && !proof.server('GET /notes', 'print(1)'), 'proof: the addresses a request names are visited');
  put('serve', 'notes.txt', 'x');
  const srv = (x) => `${f}js server.js\nrequire('http').createServer((req, res) => { ${x} }).listen(process.env.PORT || 3000, '127.0.0.1');\n${f}`;
  const served = await runIt('serve', 'a notes api in plain node: server.js listens on 127.0.0.1 and the port from process.env.PORT. GET /notes gives a json list', [srv('res.end(req.params.id);'), srv("res.end('[]');")]);
  expect(served.asked.length === 2 && /GET \/notes -> no answer/.test(JSON.stringify(served.asked[1])) && /TypeError/.test(JSON.stringify(served.asked[1])) && /answered 1 request/.test(served.out), `agent: a server that crashes at the first request is found and repaired${(served.asked.length === 2 ? '' : `\n${served.out}`)}`);
  // a change that changes nothing
  put('noop', 'package.json', '{ "name": "noop" }');
  put('noop', 'a.js', 'const n = 1;\n');
  put('noop', 'b.js', 'const b = 1;\n');
  const noop = await runIt('noop', 'set n to 2', [`${f}edit a.js\n${change('const n = 1;', 'const n = 1;')}\n${f}`, `${f}edit a.js\n${change('const n = 1;', 'const n = 2;')}\n${f}`]);
  expect(/Your last answer changed nothing/.test(JSON.stringify(noop.asked[1] || '')) && /n = 2/.test(fs.readFileSync(path.join(tmp, 'noop', 'a.js'), 'utf8')), 'agent: a change with the same lines before and after is sent back');
  // a page that loads a file nobody wrote, and a renamed file that stayed
  put('refs', 'index.html', '<link rel="stylesheet" href="style.css">\n<script src="https://x.y/z.js"></script><script src="/src/main.jsx"></script><script src="script.js"></script>\n');
  put('refs', 'style.css', 'a { color: red; }\n');
  const refs = K.broken(path.join(tmp, 'refs'), ['index.html', 'style.css'], ['index.html']);
  expect(refs.length === 1 && /index\.html:2 loads "script\.js"/.test(refs[0]) && P.oneFile('just one index.html no react') === 'index.html' && !P.oneFile('make a page'), 'calls: a page that loads a missing script is noticed');
  put('old', 'src/prices.js', 'exports.p = 1;\n');
  put('old', 'src/cart.js', "require('./catalog');\n");
  put('old', 'src/catalog.js', 'exports.p = 1;\n');
  const oRoot = path.join(tmp, 'old');
  const oList = ['src/prices.js', 'src/cart.js', 'src/catalog.js'];
  const left = K.leftOver(oRoot, oList, 'rename the file prices.js to catalog.js', ['src/catalog.js']);
  put('old', 'src/cart.js', "require('./prices');\n");
  expect(left.join() === 'src/prices.js' && !K.leftOver(oRoot, oList, 'rename the file prices.js to catalog.js', ['src/catalog.js']).length && !K.leftOver(oRoot, oList, 'copy prices.js to catalog.js', ['src/catalog.js']).length, 'calls: after a rename the old file goes, unless something still uses it');
  put('told', 'notes.txt', 'x');
  const called = await runIt('told', 'write app.js in node: "node app.js add milk" adds one, "node app.js list" shows them', [
    `${f}js app.js\nconst [cmd, ...words] = process.argv.slice(2);\nif (cmd === 'add') { require('fs').appendFileSync('items.txt', words.join(' ') + '\\n'); console.log('Added ' + words.join(' ')); } else console.log(require('fs').existsSync('items.txt') ? require('fs').readFileSync('items.txt', 'utf8') : 'Nothing here.');\n${f}\n${f}run\nnode app.js\n${f}\n${f}run\nnode app.js list\n${f}`, 'Both are right.',
  ]);
  expect(called.asked.length === 2 && /words\] = process\.argv\.slice\(2\)/.test(JSON.stringify(called.asked[0].messages.slice(-1))) && /on a fresh copy/.test(JSON.stringify(called.asked[1])) && !proof.callNote('make app.js in node') && /sys\.argv/.test(proof.callNote('"python x.py add 1" adds')), `agent: a request that shows how the program is called says so to the model, and its examples run only once${called.asked.length === 2 ? '' : `\n${called.out}`}`);
  // a rename needs no AI
  const REN = src('rename.js');
  put('ren', 'package.json', '{ "name": "ren", "scripts": { "test": "node test.js" } }');
  put('ren', 'src/prices.js', "// price of one thing\nfunction price(id) {\n  return { a: 1 }[id];\n}\nconst all = (list) => list.map((x) => price(x.id));\nmodule.exports = { price, all };\n");
  put('ren', 'src/cart.js', "const { price } = require('./prices');\nconst prices = require('./prices');\nconst item = { price: 5 };\nmodule.exports = () => price('a') + prices.price('a') + item.price;\n");
  put('ren', 'src/other.js', "const price = 3;\nmodule.exports = price;\n");
  put('ren', 'test.js', "require('assert').strictEqual(require('./src/cart')(), 7);\nrequire('assert').strictEqual(require('./src/prices').price('a'), 1);\n");
  const ren = await runIt('ren', 'rename the function price to priceOf everywhere, also the file prices.js to catalog.js. everything has to work like before', ['no']);
  const renCart = fs.readFileSync(path.join(tmp, 'ren', 'src', 'cart.js'), 'utf8');
  expect(!ren.asked.length && /It works: npm test/.test(ren.out) && !fs.existsSync(path.join(tmp, 'ren', 'src', 'prices.js')) && renCart.includes("priceOf('a') + prices.priceOf('a') + item.price") && /const price = 3/.test(fs.readFileSync(path.join(tmp, 'ren', 'src', 'other.js'), 'utf8')), `rename: done exactly, without the AI, and proven by the tests${ren.asked.length ? `\n${ren.out}` : ''}`);
  const unclear = (code, ask = 'rename f to g') => { put('unclear', 'a.js', code); return REN.plan(path.join(tmp, 'unclear'), ['a.js'], ask); };
  expect(!unclear('function f() {}\nconst h = (f) => f;\n') && !unclear('function f() {}\nconst g = 1;\n') && !unclear('function f() {}\nconst o = { f };\n') && !unclear('x;\n') && !unclear('function f() {}\n', 'f is slow, rename nothing') && unclear('function f() {}\nf(); // "f"\nconst s = `${f()} f`;\n').write.get('a.js') === 'function g() {}\ng(); // "f"\nconst s = `${g()} f`;\n' && REN.plan(path.join(tmp, 'unclear'), ['a.js'], 'rename f to g and make it faster').more, 'rename: anything unclear is left to the AI');
  // asked for tests, and a function that nobody calls
  put('half', 'package.json', '{ "name": "half", "scripts": { "test": "node test.js" } }');
  put('half', 'src/cart.js', 'module.exports = { total: (n) => n };\n');
  put('half', 'test.js', "require('assert').strictEqual(require('./src/cart').total(1), 1);\n");
  // the first answer goes to the planner, which finds no plan needed
  const partly = await runIt('half', 'src/cart.js: total(n) adds the fee of 5 from src/fee.js, add tests for it', [
    'No plan needed.',
    `${f}js src/fee.js\nmodule.exports = { fee: () => 5 };\n${f}\n${f}js src/cart.js\nconst { fee } = require('./fee');\nmodule.exports = { total: (n) => n };\n${f}`,
    `${f}js src/cart.js\nconst { fee } = require('./fee');\nmodule.exports = { total: (n) => n + fee() };\n${f}\n${f}js test.js\nrequire('assert').strictEqual(require('./src/cart').total(1), 6);\n${f}`,
  ]);
  expect(partly.asked.length === 3 && /no test file was written/.test(JSON.stringify(partly.asked[2])) && /never uses it/.test(JSON.stringify(partly.asked[2])) && /It works: npm test/.test(partly.out), `agent: missing tests and a function nobody calls are asked for${partly.asked.length === 2 ? '' : `\n${partly.out}`}`);
  const counting = `READ ai/src/chats.js 51: ${Array.from({ length: 200 }, (x, i) => `if (d === ${i + 1}) return '${i + 1} days ago'; `).join('')}`;
  const countAt = src('files.js').loopStart(counting);
  const table = Array.from({ length: 300 }, (x, i) => `  [${i}, '${String.fromCharCode(97 + (i % 26))}${i * 7}'],`).join('\n');
  expect(countAt > 20 && countAt < 400 && src('files.js').loopStart(table) < 0, 'files: counting up the same text without end is stopped, a real table is not');
  const CM = src('commands.js');
  const copied = CM.parse('```run\nnpm install\nExit code 0.\nOutput:\nup to date, audited 2 packages in 1s\n\nfound 0 vulnerabilities\n\n$ npm run report\nExit code 0.\nOutput:\nRunning the report...\n```').map((c) => c.cmd);
  expect(copied.join(' | ') === 'npm install | npm run report', 'commands: output copied into a run block is not run');
  const chance = src('chat.js').ChatViewProvider.prototype.answerChance.call({ tries: 0, proofFails: 0 }, { role: 'user', kind: 'commands', content: '$ npm test\nExit code 1.\n\nThese are the same commands as before with the same result. Do not run them again' });
  expect(chance.temperature === 0.8, 'agent: after the same commands with the same result, the next answer is freer');
  const firstAsk = over.asked[0] || {};
  const freshAsk = over.asked[3] || {};
  expect(firstAsk.temperature === 0 && firstAsk.seed === 1 && freshAsk.temperature === 0.8 && freshAsk.seed > 1 && (over.asked[1] || {}).temperature > 0 && (over.asked[1] || {}).seed !== (over.asked[2] || {}).seed, 'agent: the same request gets the same answer, a repair or a new try asks for another one');
  expect(src('agent.js').wantedFiles('a notes api in plain node without packages: server.js listens on 127.0.0.1', []).join() === 'server.js' && !src('agent.js').wantedFiles('no README.md and without style.css', []).length, 'agent: "without packages: server.js" still wants server.js');
  put('body', 'server.js', "const http = require('http');\nhttp.createServer((req, res) => res.end(req.body.text)).listen(1);\n");
  expect(/never fills it/.test(K.slips(path.join(tmp, 'body'), ['server.js']).join()), 'calls: req.body in a plain node server is pointed out');
  put('params', 'server.js', "const http = require('http');\nhttp.createServer((req, res) => { const { id } = req.params; res.end(id); }).listen(1);\n");
  expect(/req\.params or req\.query/.test(K.slips(path.join(tmp, 'params'), ['server.js']).join()) && /read the body first/.test(src('hints.js').hint('SyntaxError: "undefined" is not valid JSON')), 'calls: req.params in a plain node server, and JSON.parse of nothing, are explained');
  const plain = MI.honest('http://s/v1', 'mystery');
  expect(/small model/.test(plain.join()) && !MI.honest('', 'gpt-5').some((l) => /small/.test(l)) && !MI.honest('', '').length && /pictures/.test(MI.honest('', 'qwen2.5-coder:14b').join()), 'model: settings say honestly what a model is good at');
  put('fnval', 'src/d.js', "function delivery(sum) { return sum > 5 ? 0 : 490; }\nmodule.exports = { delivery };\n");
  put('fnval', 'src/cart.js', "const { delivery } = require('./d');\nfunction total(s, on) { return on ? s + delivery : s; }\nfunction ok(s) { return s + delivery(s); }\nmodule.exports = { total, ok };\n");
  const fnSlips = K.slips(path.join(tmp, 'fnval'), ['src/cart.js']).join();
  put('fnval2', 'src/d.js', "function delivery(sum) { return 1; }\nmodule.exports = { delivery };\n");
  put('fnval2', 'src/cart.js', "const { delivery } = require('./d');\nfunction total(s) { return s + delivery(s); }\nmodule.exports = { total };\n");
  expect(/the function delivery itself/.test(fnSlips) && !/itself/.test(K.slips(path.join(tmp, 'fnval2'), ['src/cart.js']).join()), 'calls: a function added without being called is pointed out');
  const H3 = src('hints.js');
  expect(/\{ \} braces/.test(H3.hint("SyntaxError: Identifier 'todos' has already been declared")) && /const result = winner\(/.test(H3.hint("ReferenceError: Cannot access 'winner' before initialization")), 'hints: a name declared twice in a switch, and a variable that hides its function, say how to fix them');
  const pushUps = 'pls make me litle page where i can cout my push ups, plus minus button and shoud not forget when i close it. just one index.html no react';
  const pushSaid = P.meant(pushUps).join(' ');
  expect(/localStorage/.test(pushSaid) && /no framework/.test(pushSaid) && !P.isWebsite(pushUps) && P.isWebsite('a website for my bakery') && /data\.json/.test(P.meant('a node cli todo list that does not forget the items when it restarts').join()) && !P.meant('fix the sum in cart.js').length, 'plan: everyday words become what they mean in code, and a counter page is no business website');
  expect(/minimax/.test(P.meant('bestMove gives the index of the best field and must never lose').join()) && !/minimax/.test(P.meant('a page to count push ups').join()), 'plan: "never loses" comes with how a perfect player is made');
  put('own', 'notes.txt', 'x');
  const ownServer = await runIt('own', 'a notes api in plain node: server.js listens on 127.0.0.1 and the port from process.env.PORT. GET /notes gives a json list', [`${f}js server.js\nrequire('http').createServer((req, res) => res.end('[]')).listen(process.env.PORT || 3000, '127.0.0.1');\n${f}\n${f}run\nnode server.js\ncurl http://127.0.0.1:3000/notes\n${f}`, 'Done.', 'Done.']);
  expect(/answered 1 request/.test(ownServer.out) && !/curl/.test(ownServer.out), `agent: a server the model starts gets its requests and is closed, it never runs on${/answered/.test(ownServer.out) ? '' : `\n${ownServer.out}`}`);
  put('noscript', 'a.js', 'x');
  const CM2 = src('commands.js');
  expect(CM2.missingScript('node index.js add apple', path.join(tmp, 'noscript')) === 'index.js' && !CM2.missingScript('node a.js', path.join(tmp, 'noscript')) && !CM2.missingScript('npm test', path.join(tmp, 'noscript')) && !CM2.missingScript('node -e "1"', path.join(tmp, 'noscript')), 'commands: a command for a file that is not there is skipped');
  put('hide', 'game.js', "function winner(b) { return b[0]; }\nfunction score(b) {\n  const winner = winner(b);\n  return winner ? 1 : 0;\n}\nconst result = winner([1]);\nmodule.exports = { score, result };\n");
  const hid = K.slips(path.join(tmp, 'hide'), ['game.js']);
  expect(hid.length === 1 && /game\.js:3: "const winner = winner/.test(hid[0]), 'calls: a variable named like the function it calls is pointed out');
  put('order', 'a.js', 'const a = 1;\n');
  put('order', 'b.js', 'const b = 1;\n');
  put('order', 'c.js', 'const c = 1;\n');
  const ordered = src('files.js').projectSnapshot(path.join(tmp, 'order'), 24000, null, '', ['a.js']).text;
  expect(ordered.indexOf('a.js') > ordered.indexOf('c.js') && ordered.indexOf('b.js') < ordered.indexOf('c.js'), 'files: files changed in this request come last, so a local model reads less again');
  // fixed in one file, broken in another: the broken change is taken back without the AI
  put('left', 'package.json', '{ "name": "left", "scripts": { "test": "node test.js" } }');
  put('left', 'src/d.js', 'module.exports = (s) => Math.round(10 / 100 * 100);\n');
  put('left', 'src/cart.js', "const d = require('./d');\nmodule.exports = (s) => s - d(s);\n");
  put('left', 'test.js', "require('assert').strictEqual(require('./src/cart')(100), 90);\n");
  const leftRun = await runIt('left', 'the discount is wrong, 100 with 10 percent off should be 90', [`${f}js src/d.js\nmodule.exports = (s) => Math.round(s * 10 / 100);\n${f}\n${f}js src/cart.js\nconst d = require('./d');\nmodule.exports = (s) => s - d(s) / 100;\n${f}`, 'x', 'x']);
  put('left2', 'package.json', '{ "name": "left2", "scripts": { "test": "node test.js" } }');
  put('left2', 'src/d.js', 'module.exports = (s) => Math.round(10 / 100 * 100);\n');
  put('left2', 'src/cart.js', "const d = require('./d');\nmodule.exports = (s) => s - d(s);\n");
  put('left2', 'test.js', "require('assert').strictEqual(require('./src/cart')(100), 90);\n");
  const left2 = await runIt('left2', 'the discount is wrong, 100 with 10 percent off should be 90', [`${f}js src/d.js\nmodule.exports = (s) => Math.round(s * 10 / 100);\n${f}\n${f}js src/cart.js\nconst d = require('./d');\nmodule.exports = (s) => s - d(s) / 100;\n${f}\n${f}run\nnpm test\n${f}`, 'x', 'x']);
  expect(/without the change to src\/cart\.js/.test(left2.out), `agent: also when the model runs the tests itself, the change that broke them is taken back${/without the change/.test(left2.out) ? '' : `\n${left2.out}`}`);
  put('left3', 'package.json', '{ "name": "left3", "scripts": { "test": "node test.js" } }');
  put('left3', 'src/d.js', 'module.exports = (s) => 0;\n');
  put('left3', 'src/cart.js', "const d = require('./d');\nmodule.exports = (s) => s;\n");
  put('left3', 'test.js', "require('assert').strictEqual(require('./src/cart')(100), 100);\n");
  const left3 = await runIt('left3', 'add a fee of 5 from src/d.js to the cart total, with a test', ['No plan needed.', `${f}js src/d.js\nmodule.exports = (s) => 5;\n${f}\n${f}js src/cart.js\nconst d = require('./d');\nmodule.exports = (s) => s + d(s);\n${f}\n${f}js test.js\nrequire('assert').strictEqual(require('./src/cart')(100), 100);\n${f}`, 'x', 'x']);
  expect(!/without the change/.test(left3.out) && /s \+ d\(s\)/.test(fs.readFileSync(path.join(tmp, 'left3', 'src', 'cart.js'), 'utf8')), 'agent: when the tests were changed too, no change is taken back to please them');
  expect(/without the change to src\/cart\.js/.test(leftRun.out) && /s - d\(s\);/.test(fs.readFileSync(path.join(tmp, 'left', 'src', 'cart.js'), 'utf8')) && leftRun.asked.length === 1, `agent: a change that broke the tests while another fixed the bug is taken back${/without the change/.test(leftRun.out) ? '' : `\n${leftRun.out}`}`);
  put('empty', 'a.js', 'const n = 1;\n');
  const emptyRun = await runIt('empty', 'set n to 2 in a.js', ['', `${f}js a.js\nconst n = 2;\n${f}`, 'Done.']);
  expect(emptyRun.asked.length >= 2 && emptyRun.asked[1].temperature >= 0.8 && /n = 2/.test(fs.readFileSync(path.join(tmp, 'empty', 'a.js'), 'utf8')), 'agent: an empty answer is asked for once more');
  const crud = proof.server('GET /notes gives a json list, POST /notes with {"text":"..."} adds one, DELETE /notes/<id> removes it', 'process.env.PORT; s.listen(1)');
  expect(crud.asks.map((a) => a.method + a.url + a.body + (a.withId ? '+id' : '')).join(' ') === 'GET/notes POST/notes{"text":"hello"} DELETE/notes/+id', 'proof: "..." in a request body is sent as real text, and /notes/<id> gets the id later');
  put('crud', 'notes.txt', 'x');
  const crudSrv = (post) => `${f}js server.js\nconst notes = [];\nrequire('http').createServer((req, res) => {\n  if (req.method === 'GET') return res.end(JSON.stringify(notes));\n  if (req.method === 'POST') { ${post} }\n  if (req.method === 'DELETE') { notes.length = 0; res.statusCode = 204; return res.end(); }\n  res.statusCode = 404; res.end();\n}).listen(process.env.PORT || 3000, '127.0.0.1');\n${f}`;
  const crudRun = await runIt('crud', 'a notes api in plain node: server.js listens on 127.0.0.1 and the port from process.env.PORT. GET /notes gives a json list, POST /notes with {"text":"..."} adds one and answers with it and its id, DELETE /notes/<id> removes it', [
    crudSrv("res.statusCode = 400; return res.end('{\"error\":\"missing text\"}');"),
    crudSrv("let b = ''; req.on('data', (d) => b += d); req.on('end', () => { let x; try { x = JSON.parse(b); } catch { res.statusCode = 400; return res.end(); } const n = { id: 1, text: x.text }; notes.push(n); res.statusCode = 201; res.end(JSON.stringify(n)); }); return;"),
  ]);
  expect(crudRun.asked.length === 2 && /read the whole body first/.test(JSON.stringify(crudRun.asked[1])) && /answered 5 requests/.test(crudRun.out), `agent: an api that never reads what is sent is found, and adding, listing and removing are tried${crudRun.asked.length === 2 ? '' : `\n${crudRun.out}`}`);
  expect(/490 cents while the amount is below 5000 cents, and 0 when it is 5000 or more/.test(P.meant('add delivery: delivery(sum) which is 490 cents, but free from 5000 cents on').join()), 'plan: "free from 5000 on" is said the right way round');
  put('destr', 'src/d.js', 'function delivery(s) { return 1; }\nmodule.exports = { delivery };\n');
  put('destr', 'src/cart.js', "const { delivery } = require('./d');\nfunction total(cart, code, { delivery = false } = {}) {\n  return delivery ? 1 : 0;\n}\nmodule.exports = { total };\n");
  expect(/the parameter "delivery" of total has the same name/.test(K.slips(path.join(tmp, 'destr'), ['src/cart.js']).join()), 'calls: a name inside { } of a parameter that hides an import is pointed out');
  const copiedRead = src('files.js').lookUp(path.join(__dirname, '..'), [{ type: 'read', what: "ai/src/chats.js 51: return d === 1 ? 'yesterday' : `${d} days ago`;" }]);
  expect(/ai\/src\/chats\.js lines 31-/.test(copiedRead.text || copiedRead) && !/no such file/.test(JSON.stringify(copiedRead)), 'files: "READ file 51: some code" reads that file around line 51');
  put('piece', 'big.js', Array.from({ length: 30 }, (_, i) => `const v${i} = ${i};`).join('\n') + '\nmodule.exports = { v0 };\n');
  const piece = await runIt('piece', 'big.js: v3 should be 33', [`${f}js big.js\nconst v3 = 33;\n${f}`, `${f}edit big.js\n<<<<<<< SEARCH\nconst v3 = 3;\n=======\nconst v3 = 33;\n>>>>>>> REPLACE\n${f}`, 'x']);
  const bigNow = fs.readFileSync(path.join(tmp, 'piece', 'big.js'), 'utf8');
  expect(/const v3 = 33;/.test(bigNow) && /const v29 = 29;/.test(bigNow) && /in place of all 31 lines/.test(JSON.stringify(piece.asked)), `agent: a few lines written in place of a whole file are not made, and the model is told why${/v29/.test(bigNow) ? '' : `\n${piece.out}`}`);
  expect(/never express/.test(P.meant('a notes api in plain node without packages').join()) && !P.meant('a notes api in node').some((l) => /express/.test(l)), 'plan: "without packages" is said plainly, and only when asked');
  put('bare', 'notes.txt', 'x');
  const bare = await runIt('bare', 'hello.js prints hi, in plain node without packages', [`${f}js hello.js\nconsole.log('hi');\n${f}\n${f}run\nnpm install express\n${f}`, 'x', 'x']);
  expect(/Skipped npm install express: the request says no packages/.test(bare.out) && !fs.existsSync(path.join(tmp, 'bare', 'node_modules')), `agent: a package is not installed when the request says without packages${/no packages/.test(bare.out) ? '' : `\n${bare.out}`}`);
  put('marks', 'notes.txt', 'x');
  await runIt('marks', 'add.js exports add(a, b)', [`${f}js add.js\n=======\nmodule.exports = { add: (a, b) => a + b };\n>>>>>>> REPLACE\n${f}`, 'x']);
  expect(fs.readFileSync(path.join(tmp, 'marks', 'add.js'), 'utf8') === 'module.exports = { add: (a, b) => a + b };\n', 'agent: lines left over from an edit block never end up in a written file');
  const echoed = src('edits.js').apply("const assert = require('assert');\nconst { total } = require('./cart');\n\nassert.strictEqual(total(1), 1);\nconsole.log('ok');\n", [{ search: ["assert.strictEqual(total(1), 1);", "console.log('ok');"], replace: ["const assert = require('assert');", "const { total } = require('./cart');", "assert.strictEqual(total(1), 1);", "assert.strictEqual(total(2), 2);", "console.log('ok');"] }]);
  expect(echoed.text.split('require(').length === 3 && /total\(2\)/.test(echoed.text) && /console\.log\('ok'\);\n$/.test(echoed.text), 'edits: lines from just above a change that the new lines repeat are not added twice');
  const kept2 = src('edits.js').apply('a();\nb();\n', [{ search: ['b();'], replace: ['a();', 'b();'] }]);
  expect(kept2.text === 'a();\na();\nb();\n', 'edits: a short line written twice on purpose stays');
  put('params2', 'notes.txt', 'x');
  const params2 = await runIt('params2', 'a page counter in plain node without packages: server.js answers GET /count', [`${f}js server.js\nconst http = require('http');\nhttp.createServer((req, res) => { const { id } = req.params; res.end(String(id)); }).listen(process.env.PORT || 3000, '127.0.0.1');\n${f}\n${f}run\nnode server.js\n${f}`, 'x', 'x', 'x']);
  expect(params2.asked.some((a) => /Glazecode also sees this in the code:[\s\S]*req\.params or req\.query/.test(JSON.stringify(a))), `agent: when a command fails, what is visibly wrong in the code goes with it${params2.asked.length ? '' : `\n${params2.out}`}`);
  const arrowed = src('edits.js').apply("function ago(ms) {\n  const s = ms;\n  if (s < 60) return 'now';\n  if (s < 864000) return 'h';\n  return 'd';\n}\n", [{ search: ['const ago = (ms) => {', '  const s = ms;', "  if (s < 60) return 'now';", "  if (s < 864000) return 'h';", "  return 'd';", '};'], replace: ['const ago = (ms) => {', '  const s = ms;', "  if (s < 60) return 'now';", "  if (s < 86400) return 'h';", "  return 'd';", '};'] }]);
  expect(arrowed.done === 1 && /^function ago\(ms\) \{/.test(arrowed.text) && /s < 86400\) return 'h'/.test(arrowed.text), 'edits: SEARCH lines written a bit differently from the file still change just the lines that differ');
  const vague = src('edits.js').apply('a = 1;\nb = 2;\nc = 3;\n', [{ search: ['x = 9;', 'y = 9;', 'z = 9;'], replace: ['x = 9;', 'y = 8;', 'z = 9;'] }]);
  expect(vague.done === 0 && vague.failed.length === 1, 'edits: SEARCH lines that are not in the file at all change nothing');
  expect(/no req\.body and no req\.params/.test(P.meant('a notes api in plain node without packages: GET /notes lists, POST /notes adds').join()) && !P.meant('a notes page in plain html').some((l) => /req\.body/.test(l)), 'plan: a plain node web api gets the way to read a body and an id');
  const ef = src('proof.js').exampleFaults([{ cmd: 'node index.js add buy milk', code: 0, out: "Error loading data: Error: ENOENT: no such file\n    at load (index.js:9:26)" }, { cmd: 'node index.js list', code: 0, out: '' }]);
  expect(ef.some((x) => /does not show "buy milk"/.test(x)) && ef.some((x) => /printed an error: Error loading data/.test(x)), 'proof: an added item missing from the list, and an error with exit code 0, are faults');
  expect(!src('proof.js').exampleFaults([{ cmd: 'node index.js add buy milk', code: 0, out: 'added' }, { cmd: 'node index.js list', code: 0, out: '1. buy milk' }]).length, 'proof: a list that shows what was added is fine');
  put('req', 'src/delivery.js', 'function delivery(sum) { return sum < 5000 ? 490 : 0; }\nmodule.exports = { delivery };\n');
  put('req', 'src/cart.js', "const { price } = require('./prices');\nfunction total(s, o) { return s + (o ? delivery(s) : 0); }\nmodule.exports = { total };\n");
  put('req', 'src/prices.js', 'module.exports = { price: () => 1 };\n');
  put('req', 'src/other.js', "function f(delivery) { return delivery(1); }\nmodule.exports = { f };\n");
  const reqFix = src('autofix.js').requires(path.join(tmp, 'req'), ['src/cart.js', 'src/other.js']);
  const cartNow = fs.readFileSync(path.join(tmp, 'req', 'src', 'cart.js'), 'utf8');
  expect(reqFix.length === 1 && /require\('\.\/prices'\);\nconst \{ delivery \} = require\('\.\/delivery'\);/.test(cartNow) && !/require/.test(fs.readFileSync(path.join(tmp, 'req', 'src', 'other.js'), 'utf8')) && !src('autofix.js').requires(path.join(tmp, 'req'), ['src/cart.js']).length, 'autofix: a forgotten require of a project function is added, a parameter of that name gets none, and twice changes nothing');
  put('exp', 'src/delivery.js', 'function delivery(sum) { return sum < 5000 ? 490 : 0; }\n');
  put('exp', 'src/cart.js', "const { delivery } = require('./delivery');\nmodule.exports = { total: (s) => s + delivery(s) };\n");
  const expFix = src('autofix.js').requires(path.join(tmp, 'exp'), ['src/delivery.js', 'src/cart.js']);
  expect(expFix.length === 1 && /\nmodule\.exports = \{ delivery \};\n$/.test(fs.readFileSync(path.join(tmp, 'exp', 'src', 'delivery.js'), 'utf8')) && !src('autofix.js').requires(path.join(tmp, 'exp'), ['src/delivery.js', 'src/cart.js']).length, 'autofix: a function another file asks for but that was never exported gets exported, once');
  expect(proof.examples('"node t.js add milk" adds, "node t.js list" lists, "node t.js done 1" checks it off', ['t.js'], { recheck: true }).join('; ') === 'node t.js add milk; node t.js list; node t.js done 1; node t.js list' && proof.examples('"node t.js add milk" adds, "node t.js list" lists, "node t.js done 1" checks it off', ['t.js']).length === 3, 'proof: after an example that checks one off, the list is shown once more');
  const same = src('proof.js').exampleFaults([{ cmd: 'node t.js add milk', code: 0, out: 'ok' }, { cmd: 'node t.js list', code: 0, out: '1. milk' }, { cmd: 'node t.js done 1', code: 0, out: 'ok' }, { cmd: 'node t.js list', code: 0, out: '1. milk' }]);
  const differs = src('proof.js').exampleFaults([{ cmd: 'node t.js add milk', code: 0, out: 'ok' }, { cmd: 'node t.js list', code: 0, out: '1. [ ] milk' }, { cmd: 'node t.js done 1', code: 0, out: 'ok' }, { cmd: 'node t.js list', code: 0, out: '1. [x] milk' }]);
  expect(same.some((x) => /changed nothing/.test(x)) && !differs.length, 'proof: a "done" that changes nothing in the list is a fault');
  const H2 = src('hints.js');
  put('hint', 'a.js', "const a = '{';\nfunction total(x) {\n  if (x) {\n    return 1;\n  }\n  return 2;\n\nmodule.exports = { total };\n");
  expect(/opened in line 2 is never closed/.test(H2.snippet('a.js:9 SyntaxError: Unexpected end of input', path.join(tmp, 'hint'))) && H2.unclosed('f(() => { return `a${1}`; }); // (\n') === 0, 'hints: a missing bracket is shown where it was opened, not at the end of the file');
  const closed = src('edits.js').apply('function a() {\n  return 1;\n}\nb();\n', [{ search: ['function a() {', '  return 1;', '}'], replace: ['function a() {', '  if (x) { y(); }', '  return 2;'] }]).text;
  const leftOpen = src('edits.js').apply('function a() {\n  return 1;\n}\n', [{ search: ['function a() {', '  return 1;', '}'], replace: ['function a() {', '  return 2;', '}'] }]).text;
  expect(closed === 'function a() {\n  if (x) { y(); }\n  return 2;\n}\nb();\n' && leftOpen === 'function a() {\n  return 2;\n}\n', 'edits: a closing bracket the new lines forgot comes back');
  expect(P.parseSteps('1. Add it to a.js | done when: f(1) is 2\n2. Test a.js | done when: f(1) is 2\n3. Use it in b.js | done when: b works\n4. Test the app').length === 2, 'plan: steps with the same goal are one step, and testing is none');
  const E2 = src('edits.js');
  const full = "module.exports = { winner, best };\nfunction winner(b) {\n  return b[0];\n}\n// the best field\nfunction best(b) {\n  return 1;\n}\nfunction gone() {\n  return 2;\n}\n";
  const half = "module.exports = { winner, best };\nfunction winner(b) {\n  return b[1];\n}\n";
  const saved = E2.keepLost(full, half, 'game.js');
  expect(saved.kept.join() === 'best' && /b\[1\]/.test(saved.text) && /the best field\nfunction best/.test(saved.text) && !E2.keepLost(full, half.replace(', best', ''), 'game.js').kept.length
    && !E2.keepLost(full, `const best = () => 3;\n${half}`, 'game.js').kept.length && !E2.keepLost(full, `const { best } = require('./b');\n${half}`, 'game.js').kept.length && !E2.keepLost(full, half, 'game.py').kept.length,
  'edits: a function that a rewritten file still needs is never lost');
  const loose = E2.hunks('<<<<<<< SEARCH\n11 a();\n12   b();\n>>>>>>> REPLACE\n11 a();\n12   c();');
  expect(loose.length === 1 && E2.apply('a();\n  b();\n', loose).text === 'a();\n  c();\n' && E2.apply('1 a\n5 b\n', [{ search: ['1 a', '5 b'], replace: ['x'] }]).text === 'x\n', 'edits: a missing ======= and copied line numbers do no harm');
  expect(E2.newFile('', [{ search: ['a', 'b'], replace: ['a', 'b'] }]) === 'a\nb\n' && !E2.newFile('', [{ search: ['a();'], replace: ['b();'] }]), 'edits: a new file written as its own change is a new file, a change to a missing file is not');
  expect(!P.needsPlan('pls make me a little page to count push ups, just one index.html no react', { projectFiles: 0 }) && P.parseSteps('1. Create a new directory for the project.\n2. Add a list').length === 1, 'plan: one file is built in one go, and the project folder is no step');
  expect(C.parse('```run npm test\n# Run the tests\n```').map((c) => c.cmd).join() === 'npm test', 'commands: one written right behind "run" counts');
  put('lib', 'package.json', '{ "dependencies": { "tinytable": "^3.0.0" } }');
  put('lib', 'node_modules/tinytable/package.json', '{ "name": "tinytable", "version": "3.2.0", "types": "index.d.ts" }');
  put('lib', 'node_modules/tinytable/index.d.ts', 'export declare function layout(o: object): string;\n');
  put('lib', 'a.js', 'one();\ntwo();\n');
  const lib = path.join(tmp, 'lib');
  expect(/function layout/.test(D.prompt(lib, false, 'use the tinytable package')) && !/function layout/.test(D.prompt(lib, false, 'fix the header')), 'docs: a package the request names comes with its documentation');
  const past = src('files.js').lookUp ? src('files.js').lookUp(lib, [{ type: 'read', what: 'a.js 151-153' }], 5000) : null;
  expect(!past || /has only 2 lines/.test(past.text) && /two\(\)/.test(past.text), 'files: reading past the end shows the end, and says so');
  const unfair = await require('./score.js').self();
  expect(!unfair.length, `scoreboard: every task fails before anything is done and can be solved${unfair.length ? `\n${unfair.join('\n')}` : ''}`);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
