# Privacy

Glazecode sends your code and prompts only to the AI model you connect. Nothing goes to us, with one exception that is **off unless you turn it on**: Help improve Glazecode.

## Help improve Glazecode

Small AI models make the same kinds of mistakes again and again, for example a phone menu that doesn't close or text that can't be read on a coloured background. Glazecode repairs many of them automatically. If you allow it, Glazecode tells us once a day how often each repair and check ran, so we can fix the most common causes first.

**Everything is anonymous.** There is no id, account or anything else that could tell us who you are, or link one day's counts to the next.

**It is off by default.** The first time you start Glazecode, it asks whether you want to help. If you close the question without answering, it stays off and Glazecode doesn't ask again. You can change it any time in Settings → `glazecode.shareCounts`.

### What is sent

Once a day, for the days before today:

```json
{
  "v": 1,
  "version": "0.4.2",
  "day": "2026-12-14",
  "counts": {
    "repair.header-menu": 2,
    "repair.unused-icons": 6,
    "error.undefined-component": 1,
    "repair-loop.fixed-after.1": 1,
    "website.kind.shop": 1,
    "website.model.7-9b": 1
  }
}
```

That's all of it: the Glazecode version, the date, and how often each named event happened. The names are a fixed list in Glazecode's own code. Glazecode refuses any name that doesn't match that list's pattern, so nothing you typed can become a name. To see exactly what is waiting to be sent, run **Glazecode: Show What "Help Improve Glazecode" Sends** from the Command Palette.

### What is never sent

- your code, files, prompts or the AI's answers
- file, folder or project names
- error messages (only a short kind, like `undefined-component`)
- the name of your model (only its size class, like `7-9b`)
- an install id, account, or anything else that would link one day's counts to the next

While the setting is off, nothing is counted at all. When you turn it off, counts that haven't been sent yet are deleted.

### Where it goes

To a small server we run on Cloudflare Workers ([source code](server/stats)). It adds each count to a total per day, version and name, and keeps nothing else: no IP addresses, no headers and no request logs. Cloudflare handles the connection like for any website; see the [Cloudflare privacy policy](https://www.cloudflare.com/privacypolicy/).

The totals are public, so anyone can see the same numbers we use: [glazecode-stats.glazecode.workers.dev/v1/totals](https://glazecode-stats.glazecode.workers.dev/v1/totals).

Builds of Glazecode that you make yourself don't send anything unless you set `statsUrl` in `brand.json`.

## Everything else

- **Updates:** Glazecode asks GitHub whether there's a newer version, at start and every 6 hours.
- **Websites Glazecode builds** load fonts and packages from the internet; [SECURITY.md](SECURITY.md) lists where from.
- **VSCodium**, which Glazecode is built on, has its telemetry removed, and Glazecode keeps it off.

Questions: open an issue on [GitHub](https://github.com/AlexOfTheForest/glazecode/issues).
