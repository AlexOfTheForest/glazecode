// Receives the anonymous daily counts from "Help improve Glazecode" and adds them up.
// It keeps one number per (day, version, name) and nothing else: no IP address, no headers,
// no request log. Anyone can read the totals at /v1/totals, the same numbers we look at.

const NAME = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*){1,2}$/;
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
});

/** The report, checked: anything that is not exactly what Glazecode sends is refused. */
export function check(r) {
  if (!r || typeof r !== 'object' || r.v !== 1) return 'unknown format';
  if (!VERSION.test(r.version || '')) return 'bad version';
  if (!DAY.test(r.day || '')) return 'bad day';
  const age = (Date.now() - Date.parse(`${r.day}T00:00:00Z`)) / 86400000;
  if (!(age >= 0 && age < 16)) return 'day out of range';
  if (!r.counts || typeof r.counts !== 'object' || Array.isArray(r.counts)) return 'bad counts';
  const names = Object.keys(r.counts);
  if (!names.length || names.length > 200) return 'bad counts';
  for (const n of names) {
    const v = r.counts[n];
    if (!NAME.test(n) || !Number.isInteger(v) || v < 1 || v > 100000) return 'bad counts';
  }
  return '';
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/v1/counts') {
      const text = await request.text();
      if (text.length > 20000) return json({ error: 'too large' }, 413);
      let report;
      try { report = JSON.parse(text); } catch { return json({ error: 'not json' }, 400); }
      const bad = check(report);
      if (bad) return json({ error: bad }, 400);
      const add = env.DB.prepare('INSERT INTO counts (day, version, name, n) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (day, version, name) DO UPDATE SET n = n + excluded.n');
      await env.DB.batch(Object.entries(report.counts).map(([name, n]) => add.bind(report.day, report.version, name, n)));
      await env.DB.prepare('INSERT INTO reports (day, version, n) VALUES (?1, ?2, 1) ON CONFLICT (day, version) DO UPDATE SET n = n + 1').bind(report.day, report.version).run();
      return json({ ok: true });
    }
    if (request.method === 'GET' && url.pathname === '/v1/totals') {
      const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 365);
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
      const version = VERSION.test(url.searchParams.get('version') || '') ? url.searchParams.get('version') : null;
      const where = version ? 'day >= ?1 AND version = ?2' : 'day >= ?1';
      const binds = version ? [since, version] : [since];
      const totals = await env.DB.prepare(`SELECT name, SUM(n) AS n FROM counts WHERE ${where} GROUP BY name ORDER BY n DESC`).bind(...binds).all();
      const reports = await env.DB.prepare(`SELECT SUM(n) AS n FROM reports WHERE ${where}`).bind(...binds).first();
      return json({ since, version, reports: (reports && reports.n) || 0, totals: Object.fromEntries(totals.results.map((r) => [r.name, r.n])) });
    }
    return json({ error: 'not found' }, 404);
  },
};
