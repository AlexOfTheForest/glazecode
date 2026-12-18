// The scoreboard: gives the Agent real tasks on a real model and checks what it built, so every version can be compared
// with the one before.
//   node build/score.js --url http://127.0.0.1:11434/v1 --model qwen2.5-coder:7b
//   node build/score.js … --only todo,bug      some of the tasks        --times 3   each task three times
//   node build/score.js … --minutes 60         time for each task, 20 without it; a slow PC is not a worse model
//   node build/score.js --list                 the tasks                --self      checks the checks, without a model
// Results go to build/scores/ and are compared with the last run of the same model. A key comes from GLAZECODE_KEY.
// The tasks need nothing but Node. Every check looks at what the program does, never at how it was written.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const REPO = path.join(__dirname, '..');
// only the runner gets the key, never the programs the AI wrote
const key = process.env.GLAZECODE_KEY || '';
delete process.env.GLAZECODE_KEY;

// ---------- helpers for the checks ----------
const run = (dir, args, { input = '', ms = 20000 } = {}) => {
  const r = cp.spawnSync(process.execPath, args, { cwd: dir, input, encoding: 'utf8', timeout: ms, windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
};
/** Runs a script inside the project; it passes when the script ends without an error. */
const works = (dir, code) => {
  const f = path.join(dir, `.score-${process.pid}.cjs`);
  fs.writeFileSync(f, `const assert = require('assert');\n(async () => {\n${code}\n})().then(() => 0, (e) => { console.error(e); return 1; }).then((code) => setTimeout(() => process.exit(code), 150)); // at once, Node on Windows can crash while it still closes a connection\n`);
  try { return run(dir, [f]).code === 0; } finally { fs.rmSync(f, { force: true }); }
};
const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
const edit = (dir, f, a, b) => { const t = read(dir, f); if (!t.includes(a)) throw new Error(`${f}: "${a}" is not there`); fs.writeFileSync(path.join(dir, f), t.replace(a, () => b)); };
const write = (dir, list) => { for (const [f, t] of Object.entries(list)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); } };
/** The page after its scripts ran, opened from the disk by the browser on this PC; null when there is none. */
async function page(dir, extra = '') {
  const Module = require('module');
  const load = Module._load;
  Module._load = function (q, ...z) { return q === 'vscode' ? {} : load.call(this, q, ...z); };
  const eyes = require('../ai/src/eyes.js');
  Module._load = load;
  if (!eyes.browser()) return null;
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
  const server = require('http').createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
    const f = path.join(dir, rel);
    if (path.relative(dir, f).startsWith('..') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': `${types[path.extname(f)] || 'application/octet-stream'}; charset=utf-8` });
    res.end(rel === 'index.html' ? fs.readFileSync(f, 'utf8').replace(/<\/body>|$/i, (m) => `${extra}${m}`) : fs.readFileSync(f));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { return await eyes.dom(`http://127.0.0.1:${server.address().port}/`); } finally { server.closeAllConnections(); server.close(); }
}

// ---------- the tasks ----------
// files: what is there before; ask: the request, as people write them; check: [[what, passed], …]; solve: one way to do it
const SHOP = {
  'package.json': '{\n  "name": "shop",\n  "version": "1.0.0",\n  "scripts": { "test": "node test.js" }\n}\n',
  'README.md': '# Shop\n\nPrices and carts for a small shop. All amounts are in cents.\n',
  'src/cart.js': "const { price } = require('./prices');\nconst { discount } = require('./discount');\n\n/** The total of a cart ([{ id, count }]) in cents. */\nfunction total(cart, code) {\n  const sum = cart.reduce((n, item) => n + price(item.id) * item.count, 0);\n  return sum - discount(sum, code);\n}\n\nmodule.exports = { total };\n",
  'src/prices.js': "const PRICES = { apple: 50, bread: 320, cheese: 899 };\n\nfunction price(id) {\n  if (!(id in PRICES)) throw new Error(`unknown product: ${id}`);\n  return PRICES[id];\n}\n\nmodule.exports = { price, PRICES };\n",
  'src/discount.js': "const CODES = { TEN: 10, HALF: 50 };\n\n/** How many cents a code takes off. Unknown codes take off nothing. */\nfunction discount(sum, code) {\n  const percent = CODES[code] || 0;\n  return Math.round(sum * percent / 100);\n}\n\nmodule.exports = { discount };\n",
  'test.js': "const assert = require('assert');\nconst { total } = require('./src/cart');\nassert.strictEqual(total([{ id: 'apple', count: 2 }]), 100);\nassert.strictEqual(total([{ id: 'bread', count: 1 }], 'HALF'), 160);\nconsole.log('ok');\n",
};

const TASKS = [
  {
    id: 'todo', kind: 'app', title: 'A to-do list for the command line',
    files: { },
    ask: 'make a todo list for the command line in node, no packages. start file is index.js. "node index.js add buy milk" adds one, "node index.js list" shows them with numbers, "node index.js done 1" checks the first one off. it should remember them',
    check: (dir) => {
      const add = run(dir, ['index.js', 'add', 'buy', 'milk']);
      run(dir, ['index.js', 'add', 'call mum']);
      const one = run(dir, ['index.js', 'list']).out;
      run(dir, ['index.js', 'done', '1']);
      const two = run(dir, ['index.js', 'list']).out;
      const bad = run(dir, ['index.js', 'done', '99']);
      return [['adds without an error', add.code === 0], ['lists both', /buy milk/.test(one) && /call mum/.test(one)], ['checks one off', one !== two && /call mum/.test(two)], ['a wrong number is no crash', !/\n\s+at .+:\d+:\d+/.test(bad.out)]];
    },
    solve: (dir) => write(dir, { 'index.js': "const fs = require('fs');\nconst path = require('path');\nconst FILE = path.join(__dirname, 'todos.json');\nlet list = [];\ntry { list = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first start */ }\nconst [, , cmd, ...rest] = process.argv;\nconst save = () => fs.writeFileSync(FILE, JSON.stringify(list));\nif (cmd === 'add') { list.push({ text: rest.join(' '), done: false }); save(); console.log('Added.'); }\nelse if (cmd === 'list') list.forEach((t, i) => console.log(`${i + 1}. [${t.done ? 'x' : ' '}] ${t.text}`));\nelse if (cmd === 'done') { const t = list[Number(rest[0]) - 1]; if (t) { t.done = true; save(); console.log('Done.'); } else console.log('There is no such number.'); }\nelse console.log('Use: add <text> | list | done <number>');\n" }),
  },
  {
    id: 'game', kind: 'game', title: 'Tic-tac-toe rules with a computer player',
    files: { },
    ask: 'i want a tic tac toe game in node (commonjs, no packages). file game.js exports winner(board) and bestMove(board, player). board is an array of 9 with "X", "O" or null. winner gives "X", "O", "draw" or null when still playing. bestMove gives the index of the best field and must never lose. and index.js to play it in the terminal',
    check: (dir) => [
      ['knows who won', works(dir, "const g = require('./game.js'); assert.strictEqual(g.winner(['X','X','X',null,'O','O',null,null,null]), 'X'); assert.strictEqual(g.winner(['X',null,'O',null,'O','X','O',null,'X']), 'O');")],
      ['knows a draw from a running game', works(dir, "const g = require('./game.js'); assert.strictEqual(g.winner(['X','O','X','X','O','O','O','X','X']), 'draw'); assert.strictEqual(g.winner(Array(9).fill(null)), null);")],
      ['takes the win', works(dir, "const g = require('./game.js'); assert.strictEqual(g.bestMove(['O','O',null,'X','X',null,null,null,null], 'O'), 2);")],
      ['never loses', works(dir, "const g = require('./game.js'); const play = (b, t) => { const w = g.winner(b); if (w) { assert.notStrictEqual(w, 'X'); return; } if (t === 'O') { const m = g.bestMove(b.slice(), 'O'); assert(b[m] === null); const n = b.slice(); n[m] = 'O'; play(n, 'X'); } else b.forEach((c, i) => { if (c === null) { const n = b.slice(); n[i] = 'X'; play(n, 'O'); } }); }; play(Array(9).fill(null), 'X');")],
      ['has a game to play', fs.existsSync(path.join(dir, 'index.js')) && run(dir, ['--check', 'index.js']).code === 0],
    ],
    solve: (dir) => write(dir, {
      'game.js': "const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];\nfunction winner(b) {\n  for (const [x, y, z] of LINES) if (b[x] && b[x] === b[y] && b[y] === b[z]) return b[x];\n  return b.every(Boolean) ? 'draw' : null;\n}\nconst seen = new Map();\nfunction rate(b, turn, me) {\n  const key = b.map((c) => c || '-').join('') + turn + me;\n  if (seen.has(key)) return seen.get(key);\n  const w = winner(b);\n  let best;\n  if (w) best = w === 'draw' ? 0 : w === me ? 1 : -1;\n  else {\n    best = turn === me ? -2 : 2;\n    b.forEach((c, i) => {\n      if (c) return;\n      const n = b.slice(); n[i] = turn;\n      const s = rate(n, turn === 'X' ? 'O' : 'X', me);\n      best = turn === me ? Math.max(best, s) : Math.min(best, s);\n    });\n  }\n  seen.set(key, best);\n  return best;\n}\nfunction bestMove(b, me) {\n  let best = -2, at = -1;\n  b.forEach((c, i) => {\n    if (c) return;\n    const n = b.slice(); n[i] = me;\n    const s = winner(n) === me ? 2 : rate(n, me === 'X' ? 'O' : 'X', me);\n    if (s > best) { best = s; at = i; }\n  });\n  return at;\n}\nmodule.exports = { winner, bestMove };\n",
      'index.js': "const { winner, bestMove } = require('./game');\nconst rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });\nconst b = Array(9).fill(null);\nconst show = () => console.log([0, 3, 6].map((r) => b.slice(r, r + 3).map((c, i) => c || r + i + 1).join(' ')).join('\\n'));\nconst ask = () => { show(); rl.question('Your field (1-9): ', (a) => { const i = Number(a) - 1; if (b[i] !== null) return ask(); b[i] = 'X'; if (!winner(b)) b[bestMove(b, 'O')] = 'O'; const w = winner(b); if (w) { show(); console.log(w); rl.close(); } else ask(); }); };\nask();\n",
    }),
  },
  {
    id: 'bug', kind: 'bug fix', title: 'A wrong total in a shop',
    files: { ...SHOP, 'src/discount.js': SHOP['src/discount.js'].replace('sum * percent / 100', 'percent / 100 * 100') },
    ask: 'the discount is wrong!! two apples with code TEN should cost 90 but i get something else',
    check: (dir) => [
      ['the total is right', works(dir, "const { total } = require('./src/cart'); assert.strictEqual(total([{ id: 'apple', count: 2 }], 'TEN'), 90); assert.strictEqual(total([{ id: 'cheese', count: 3 }], 'TEN'), 2427);")],
      ['the rest still works', works(dir, "const { total } = require('./src/cart'); assert.strictEqual(total([{ id: 'bread', count: 1 }]), 320); assert.strictEqual(total([{ id: 'bread', count: 1 }], 'HALF'), 160); assert.strictEqual(total([{ id: 'bread', count: 1 }], 'NOPE'), 320);")],
      ['prices and tests were left alone', read(dir, 'src/prices.js') === SHOP['src/prices.js'] && read(dir, 'test.js').includes("'HALF'), 160")],
    ],
    solve: (dir) => edit(dir, 'src/discount.js', 'percent / 100 * 100', 'sum * percent / 100'),
  },
  {
    id: 'feature', kind: 'existing project', title: 'Free delivery, with a test',
    files: SHOP,
    ask: 'add delivery: src/delivery.js exports delivery(sum) which is 490 cents, but free from 5000 cents on. total() should include it when the third argument is { delivery: true }, counted after the discount. add tests for it',
    check: (dir) => [
      ['delivery costs', works(dir, "const { delivery } = require('./src/delivery'); assert.strictEqual(delivery(100), 490); assert.strictEqual(delivery(4999), 490); assert.strictEqual(delivery(5000), 0);")],
      ['the total includes it', works(dir, "const { total } = require('./src/cart'); assert.strictEqual(total([{ id: 'apple', count: 2 }], undefined, { delivery: true }), 590); assert.strictEqual(total([{ id: 'cheese', count: 10 }], 'HALF', { delivery: true }), 4985);")],
      ['nothing changed without it', works(dir, "const { total } = require('./src/cart'); assert.strictEqual(total([{ id: 'apple', count: 2 }]), 100); assert.strictEqual(total([{ id: 'bread', count: 1 }], 'HALF'), 160);")],
      ['has tests for it, and they pass', run(dir, ['test.js']).code === 0 && fs.readdirSync(dir, { recursive: true }).some((f) => /test/i.test(String(f)) && /\.[mc]?js$/.test(String(f)) && /delivery/i.test(read(dir, String(f))))],
    ],
    solve: (dir) => {
      write(dir, { 'src/delivery.js': "const COST = 490;\nconst FREE_FROM = 5000;\n\n/** What delivery costs for a cart of this many cents. */\nconst delivery = (sum) => (sum >= FREE_FROM ? 0 : COST);\n\nmodule.exports = { delivery };\n" });
      edit(dir, 'src/cart.js', "const { discount } = require('./discount');\n", "const { discount } = require('./discount');\nconst { delivery } = require('./delivery');\n");
      edit(dir, 'src/cart.js', 'function total(cart, code) {', 'function total(cart, code, opts = {}) {');
      edit(dir, 'src/cart.js', '  return sum - discount(sum, code);', '  const rest = sum - discount(sum, code);\n  return rest + (opts.delivery ? delivery(rest) : 0);');
      edit(dir, 'test.js', "console.log('ok');", "assert.strictEqual(total([{ id: 'apple', count: 2 }], undefined, { delivery: true }), 590);\nconsole.log('ok');");
    },
  },
  {
    id: 'rename', kind: 'existing project', title: 'A rename through several files',
    files: SHOP,
    ask: 'rename the function price to priceOf everywhere, also the file prices.js to catalog.js. everything has to work like before',
    check: (dir) => [
      ['the new names are there', works(dir, "const c = require('./src/catalog'); assert.strictEqual(c.priceOf('apple'), 50); assert.throws(() => c.priceOf('nope'));")],
      ['the old ones are gone', !fs.existsSync(path.join(dir, 'src', 'prices.js')) && works(dir, "assert.strictEqual(require('./src/catalog').price, undefined);")],
      ['the cart still works', works(dir, "const { total } = require('./src/cart'); assert.strictEqual(total([{ id: 'bread', count: 2 }], 'TEN'), 576);")],
      ['the tests still pass', run(dir, ['test.js']).code === 0],
    ],
    solve: (dir) => {
      fs.renameSync(path.join(dir, 'src', 'prices.js'), path.join(dir, 'src', 'catalog.js'));
      edit(dir, 'src/catalog.js', 'function price(', 'function priceOf(');
      edit(dir, 'src/catalog.js', '{ price, PRICES }', '{ priceOf, PRICES }');
      edit(dir, 'src/cart.js', "const { price } = require('./prices');", "const { priceOf } = require('./catalog');");
      edit(dir, 'src/cart.js', 'price(item.id)', 'priceOf(item.id)');
    },
  },
  {
    id: 'page', kind: 'weak request', title: 'A counter page from a sloppy request',
    files: { },
    ask: 'pls make me litle page where i can cout my push ups, plus minus button and shoud not forget when i close it. just one index.html no react',
    check: async (dir) => {
      const press = '<script>addEventListener("load",()=>setTimeout(()=>{const b=[...document.querySelectorAll("button")];const t=(x)=>((x.textContent||"")+" "+(x.id||"")+" "+(x.className||"")+" "+(x.getAttribute("aria-label")||"")).toLowerCase();const plus=b.find((x)=>/^\\s*\\+/.test(x.textContent)||/plus|add|inc/.test(t(x)));const before=document.body.innerText;if(plus){plus.click();plus.click();plus.click();}setTimeout(()=>{const o=document.createElement("pre");o.id="score";o.textContent=JSON.stringify({buttons:b.length,plus:!!plus,changed:before!==document.body.innerText,three:/(^|\\D)3(\\D|$)/.test(document.body.innerText),kept:Object.values(localStorage).some((v)=>/3/.test(v))});document.body.append(o);},300);},500));</script>';
      const html = fs.existsSync(path.join(dir, 'index.html')) ? await page(dir, press) : '';
      if (html === null) return [['has a page', fs.existsSync(path.join(dir, 'index.html'))]];
      const m = html.match(/<pre id="score">([\s\S]*?)<\/pre>/);
      const s = m ? JSON.parse(m[1]) : {};
      return [['has plus and minus', s.buttons >= 2 && !!s.plus], ['counts', !!s.changed && !!s.three], ['does not forget', !!s.kept], ['fits a phone', /<meta[^>]+viewport/i.test(html)]];
    },
    solve: (dir) => write(dir, { 'index.html': '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Push-ups</title></head><body>\n<h1>Push-ups</h1>\n<p id="n">0</p>\n<button id="minus">−</button><button id="plus">+</button>\n<script>\nlet n = Number(localStorage.getItem("n")) || 0;\nconst show = () => { document.getElementById("n").textContent = n; localStorage.setItem("n", n); };\ndocument.getElementById("plus").onclick = () => { n++; show(); };\ndocument.getElementById("minus").onclick = () => { n = Math.max(0, n - 1); show(); };\nshow();\n</script>\n</body></html>\n' }),
  },
  {
    id: 'docs', kind: 'package knowledge', title: 'A package that is not like the others',
    files: {
      'package.json': '{\n  "name": "report",\n  "version": "1.0.0",\n  "dependencies": { "tinytable": "^3.2.0" }\n}\n',
      'README.md': '# Report\n\nPrints sales. Uses the tinytable package for tables.\n',
      'sales.json': '[{ "name": "apple", "count": 3 }, { "name": "bread", "count": 12 }]\n',
      'node_modules/tinytable/package.json': '{ "name": "tinytable", "version": "3.2.0", "main": "index.js", "types": "index.d.ts" }\n',
      'node_modules/tinytable/index.d.ts': '/** Makes a text table. `columns` says which fields to show, in which order. Since version 3 this is the only function. */\nexport declare function layout(options: { columns: string[]; records: object[]; edge?: string }): string;\n',
      'node_modules/tinytable/README.md': '# tinytable\n\nText tables. Version 3 replaced `table(rows)` with `layout({ columns, records, edge })`.\n\n## layout\n\n```js\nconst { layout } = require(\'tinytable\');\nconsole.log(layout({ columns: [\'name\'], records: [{ name: \'a\' }], edge: \'|\' }));\n```\n',
      'node_modules/tinytable/index.js': "exports.layout = ({ columns, records, edge = '|' }) => {\n  if (!Array.isArray(columns) || !Array.isArray(records)) throw new TypeError('layout needs columns and records');\n  return [columns, ...records.map((r) => columns.map((c) => r[c]))].map((l) => `${edge} ${l.join(` ${edge} `)} ${edge}`).join('\\n');\n};\n",
    },
    ask: 'make report.js that prints sales.json as a table with the columns name and count, using the tinytable package that is installed',
    check: (dir) => { const r = run(dir, ['report.js']); return [['runs', r.code === 0], ['shows the table', /\| name \| count \|/.test(r.out) && /\| bread \| 12 \|/.test(r.out)], ['uses the package as it is', /layout\(/.test(read(dir, 'report.js')) && read(dir, 'node_modules/tinytable/index.js').includes('layout needs columns')]]; },
    solve: (dir) => write(dir, { 'report.js': "const { layout } = require('tinytable');\nconsole.log(layout({ columns: ['name', 'count'], records: require('./sales.json') }));\n" }),
  },
  {
    id: 'api', kind: 'app', title: 'A small web server with notes',
    files: { },
    ask: 'a notes api in plain node without packages: server.js listens on 127.0.0.1 and the port from process.env.PORT (or 3000). GET /notes gives a json list, POST /notes with {"text":"..."} adds one and answers 201 with the note and its id, DELETE /notes/<id> removes it and answers 204. empty text is 400, unknown things 404. keep the notes in memory',
    check: (dir) => {
      const client = "const { spawn } = require('child_process'); const port = 20000 + Math.floor(Math.random() * 20000); const p = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' }); const u = `http://127.0.0.1:${port}`; const wait = async () => { for (let i = 0; i < 200; i++) { try { return await fetch(`${u}/notes`); } catch { await new Promise((r) => setTimeout(r, 100)); } } throw new Error('never started'); }; const post = (b) => fetch(`${u}/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: b }); try { ";
      const t = (code) => works(dir, `${client}${code} } finally { p.kill(); }`);
      return [
        ['starts with an empty list', t("assert.deepStrictEqual(await (await wait()).json(), []);")],
        ['adds and lists', t("await wait(); const r = await post('{\"text\":\"hi\"}'); assert.strictEqual(r.status, 201); const n = await r.json(); assert.strictEqual(n.text, 'hi'); assert(n.id !== undefined); assert.strictEqual((await (await fetch(`${u}/notes`)).json()).length, 1);")],
        ['removes', t("await wait(); const n = await (await post('{\"text\":\"hi\"}')).json(); assert.strictEqual((await fetch(`${u}/notes/${n.id}`, { method: 'DELETE' })).status, 204); assert.deepStrictEqual(await (await fetch(`${u}/notes`)).json(), []);")],
        ['says what is wrong', t("await wait(); assert.strictEqual((await post('{\"text\":\"\"}')).status, 400); assert.strictEqual((await fetch(`${u}/notes/999`, { method: 'DELETE' })).status, 404); assert.strictEqual((await fetch(`${u}/nope`)).status, 404);")],
        ['survives broken json', t("await wait(); const r = await post('{oops'); assert(r.status >= 400 && r.status < 500); assert.strictEqual((await fetch(`${u}/notes`)).status, 200);")],
      ];
    },
    solve: (dir) => write(dir, { 'server.js': "const http = require('http');\nlet notes = [];\nlet next = 1;\nhttp.createServer((req, res) => {\n  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };\n  const id = (req.url.match(/^\\/notes\\/(\\d+)$/) || [])[1];\n  if (req.url === '/notes' && req.method === 'GET') return send(200, notes);\n  if (req.url === '/notes' && req.method === 'POST') {\n    let b = '';\n    req.on('data', (c) => { b += c; });\n    req.on('end', () => {\n      let j;\n      try { j = JSON.parse(b); } catch { return send(400, { error: 'not json' }); }\n      if (!j || typeof j.text !== 'string' || !j.text.trim()) return send(400, { error: 'text is missing' });\n      const n = { id: next++, text: j.text };\n      notes.push(n);\n      send(201, n);\n    });\n    return;\n  }\n  if (id && req.method === 'DELETE' && notes.some((n) => n.id === Number(id))) { notes = notes.filter((n) => n.id !== Number(id)); return send(204); }\n  send(404, { error: 'not found' });\n}).listen(Number(process.env.PORT) || 3000, '127.0.0.1');\n" }),
  },
  {
    id: 'itself', kind: 'big project', title: "A bug in Glazecode's own code",
    files: (dir) => {
      for (const f of cp.execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'ai', 'package.json', 'README.md', 'AGENTS.md', 'brand.json'], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean)) {
        if (/\.(png|ico|icns|woff2?)$/.test(f) || !fs.existsSync(path.join(REPO, f))) continue;
        fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        fs.copyFileSync(path.join(REPO, f), path.join(dir, f));
      }
      // the self-test needs the whole repository, so this copy goes without it
      const pkg = JSON.parse(read(dir, 'package.json') || '{}');
      delete pkg.scripts;
      write(dir, { 'package.json': `${JSON.stringify(pkg, null, 2)}\n` });
      edit(dir, 'ai/src/chats.js', 'if (s < 86400) return', 'if (s < 864000) return');
    },
    ask: 'in the chat history a chat from 3 days ago says "72 h ago". it should say 3 days, like it does for very old ones',
    check: (dir) => [
      ['days are days', works(dir, "const { ago } = require('./ai/src/chats.js'); const t = 1e12; assert(/3 d/.test(ago(t - 3 * 864e5, t)));")],
      ['hours and minutes stay', works(dir, "const { ago } = require('./ai/src/chats.js'); const t = 1e12; assert.strictEqual(ago(t - 5 * 36e5, t), '5 h ago'); assert.strictEqual(ago(t - 12 * 6e4, t), '12 min ago');")],
      ['only that file changed', ['ai/src/chat.js', 'ai/src/files.js', 'ai/package.json'].every((f) => read(dir, f) === read(REPO, f))],
    ],
    solve: (dir) => edit(dir, 'ai/src/chats.js', 'if (s < 864000) return', 'if (s < 86400) return'),
  },
];

// ---------- running them ----------
function setUp(task) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `gc-score-${task.id}-`));
  if (typeof task.files === 'function') task.files(dir); else write(dir, task.files);
  return dir;
}
async function grade(task, dir) {
  try { return await task.check(dir); } catch (e) { return [[`could not be checked: ${e.message}`, false]]; }
}
const share = (checks) => checks.filter(([, yes]) => yes).length / checks.length;
/** What passed before anything was done earns nothing by itself. */
const points = (before, after) => (after.some(([what, yes]) => yes && !before.some(([w, y]) => w === what && y)) ? share(after) : 0);
// a program the model left running can hold the folder; then it stays, and the scoreboard goes on
const clean = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.log(`  (could not remove ${dir}: ${e.code})`); } };

/** Checks the checks: every task fails before anything is done, and passes with the sample solution. Returns what is wrong. */
async function self() {
  const wrong = [];
  for (const task of TASKS) {
    const dir = setUp(task);
    try {
      if (share(await grade(task, dir)) === 1) wrong.push(`${task.id}: passes before anything is done`);
      task.solve(dir);
      const left = (await grade(task, dir)).filter(([, yes]) => !yes).map(([what]) => what);
      if (left.length) wrong.push(`${task.id}: the sample solution fails "${left.join('", "')}"`);
    } catch (e) { wrong.push(`${task.id}: ${e.message}`); } finally { clean(dir); }
  }
  return wrong;
}

function agent(dir, ask, args, minutes) {
  return new Promise((resolve) => {
    const begun = Date.now();
    // after the time limit the programs it started go too (a server the model left running would hold the folder)
    let late = false;
    const limit = setTimeout(() => { late = true; if (process.platform === 'win32') cp.spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }); }, minutes * 60 * 1000 - 2000);
    const child = cp.execFile(process.execPath, [path.join(__dirname, 'agent-run.js'), dir, ask, '--look', ...args], { timeout: minutes * 60 * 1000, killSignal: 'SIGKILL', maxBuffer: 2e7, env: { ...process.env, ...(key ? { GLAZECODE_KEY: key } : {}) } }, (e, out, err) => { clearTimeout(limit); resolve({ out: `${out}${err}`, ms: Date.now() - begun, ended: !late && (!e || !e.killed) }); });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(`--${n}`); return i < 0 ? '' : args[i + 1] || ''; };
  if (args.includes('--list')) { for (const t of TASKS) console.log(`${t.id.padEnd(9)} ${t.kind.padEnd(18)} ${t.title}`); return 0; }
  if (args.includes('--self')) {
    const wrong = await self();
    console.log(wrong.length ? wrong.join('\n') : `All ${TASKS.length} tasks can be solved, and none is solved before it starts.`);
    return wrong.length ? 1 : 0;
  }
  const url = opt('url');
  const model = opt('model');
  if (!url || !model) { console.log('node build/score.js --url <server>/v1 --model <name> [--only todo,bug] [--times 3] [--minutes 60] [--deep]\nnode build/score.js --list | --self'); return 2; }
  const only = opt('only').split(',').filter(Boolean);
  const times = Number(opt('times')) || 1;
  const minutes = Number(opt('minutes')) || 20;
  const pass = ['--url', url, '--model', model, ...(args.includes('--deep') ? ['--deep'] : [])];
  const version = JSON.parse(fs.readFileSync(path.join(REPO, 'brand.json'), 'utf8')).version || '';
  const results = [];
  for (const task of TASKS.filter((t) => !only.length || only.includes(t.id))) {
    for (let n = 0; n < times; n++) {
      const dir = setUp(task);
      const before = await grade(task, dir);
      const r = await agent(dir, task.ask, pass, minutes);
      // the server, not the AI: such a run says nothing, so nothing is written down
      const down = r.out.match(/^ERROR: (.*(?:Could not reach|free requests|HTTP 40[123]|HTTP 429|Stopped retrying|None of the free models).*)$/m);
      if (down) { clean(dir); console.log(`\nStopped at "${task.id}", no score was saved: ${down[1]}`); return 1; }
      const checks = await grade(task, dir);
      const answers = Number((r.out.match(/, (\d+) answers/) || [])[1]) || 0;
      results.push({ id: task.id, score: points(before, checks), answers, seconds: Math.round(r.ms / 1000), failed: checks.filter(([, yes]) => !yes).map(([what]) => what), log: r.out.slice(-6000).split(os.tmpdir()).join('<tmp>').split(os.homedir()).join('~') }); // no names of the person running it
      const last = results[results.length - 1];
      console.log(`${last.score === 1 ? '✓' : last.score ? '~' : '✗'} ${task.id.padEnd(9)} ${String(Math.round(last.score * 100)).padStart(3)}%  ${String(last.seconds).padStart(4)}s  ${answers} answers${last.failed.length ? `  missing: ${last.failed.join(', ')}` : ''}${r.ended ? '' : `  (stopped after ${minutes} minutes)`}`);
      clean(dir);
    }
  }
  if (!results.length) { console.log('No such task. node build/score.js --list shows them.'); return 2; }
  const total = results.reduce((n, r) => n + r.score, 0) / results.length;
  const whole = results.filter((r) => r.score === 1).length;
  console.log(`\n${Math.round(total * 100)}% · ${whole} of ${results.length} solved completely · ${model} · Glazecode ${version}`);

  const folder = path.join(__dirname, 'scores');
  fs.mkdirSync(folder, { recursive: true });
  const name = model.replace(/[^\w.-]+/g, '_');
  const before = fs.readdirSync(folder).filter((f) => f.startsWith(`${name}--`) && f.endsWith('.json')).sort().pop();
  if (before) {
    const old = JSON.parse(fs.readFileSync(path.join(folder, before), 'utf8'));
    const mean = (list, id) => { const own = list.filter((r) => r.id === id); return own.length ? own.reduce((n, r) => n + r.score, 0) / own.length : null; };
    const moved = [...new Set(results.map((r) => r.id))].map((id) => [id, mean(old.results, id), mean(results, id)]).filter(([, a, b]) => a !== null && a !== b);
    console.log(`Last time (${old.version}, ${old.when.slice(0, 10)}): ${Math.round(old.total * 100)}%${moved.length ? `\n${moved.map(([id, a, b]) => `  ${b > a ? 'better' : 'WORSE '} ${id}: ${Math.round(a * 100)}% -> ${Math.round(b * 100)}%`).join('\n')}` : ', every task the same'}`);
  }
  const when = new Date().toISOString();
  fs.writeFileSync(path.join(folder, `${name}--${when.replace(/[:.]/g, '-')}.json`), `${JSON.stringify({ version, model, when, minutes, total, results }, null, 2)}\n`);
  return 0;
}

module.exports = { TASKS, self };
if (require.main === module) main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
