# Glazecode stats server

Adds up the anonymous daily counts from **Help improve Glazecode** (off by default, see [PRIVACY.md](../../PRIVACY.md)).
It runs as a Cloudflare Worker with a D1 database, both on the free plan.

It stores one number per day, Glazecode version and name, like `2026-12-14 · 0.4.2 · repair.header-menu · 37`.
It does not store IP addresses, headers or request logs.

## Set it up (once)

You need a free Cloudflare account and Node.js.

```powershell
cd server\stats
npx wrangler login
npx wrangler d1 create glazecode-stats
```

Copy the `database_id` it prints into `wrangler.toml`, then:

```powershell
npx wrangler d1 execute glazecode-stats --remote --file schema.sql
npx wrangler deploy
```

`deploy` prints the address, for example `https://glazecode-stats.<your-subdomain>.workers.dev`.
Put that address with `/v1/counts` at the end into `brand.json` as `statsUrl`.
The next Glazecode build sends there; builds without `statsUrl` never send anything and don't show the question.

## Read the numbers

Open `https://glazecode-stats.<your-subdomain>.workers.dev/v1/totals?days=30` (add `&version=0.4.2` for one version).

- `reports`: how many daily reports came in.
- `repair.*`: which automatic repairs ran. A high one means the instructions for that part need work.
- `error.*`: which kinds of errors the checks found.
- `repair-loop.*`: fixed after 1, 2 or 3 tries, gave up, or the same errors came back.
- `autofix.*`: mistakes Glazecode fixed without asking the AI.
- `website.*`: builds started and finished, the kind of business, and the model size class.
