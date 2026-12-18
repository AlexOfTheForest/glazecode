# Contributing

Thanks for wanting to help. Glazecode is small on purpose, so it's easy to find your way around.

It's made by one person, a student with a job, so there's no big team reviewing things. Small, clear pull requests and
bug reports with steps to reproduce get handled fastest. If a PR waits a few days, it hasn't been forgotten.

## Quick start

You need Windows and [Node.js 20+](https://nodejs.org). There are no npm dependencies, so there's nothing to install.

```powershell
git clone https://github.com/AlexOfTheForest/glazecode
cd glazecode
npm run check        # runs the self-test, takes about a minute
node dev/serve.js    # opens the chat, home and settings screens in your browser, with sample data
```

Most UI work can be done in the browser with `dev/serve.js`. To try a change in the real editor, run `npm run build:portable` and start `dist\Glazecode\Glazecode.exe`.

## Where things live

- `ai/src`: the built-in extension. `providers.js` is the only file that talks to a model, and everything it sends goes through `log.js`.
- `ai/media`: the chat, home, settings and welcome screens (plain HTML, CSS and JS).
- `build/`: the build script, the app patcher and the self-test.

The README has a [file-by-file table](README.md#how-its-built).

## Good first things to work on

Issues labeled [good first issue](../../labels/good%20first%20issue) are small and self-contained. A few that are always welcome:

- Translations: the first-start tour lives in `ai/media/welcome-i18n.js`. A fix from a native speaker is gold.
- New providers: one entry in the provider list plus a test in `build/check.js`.
- Bugs you hit with your own model. Please say which model and server you used.

## Pull requests

- Keep them focused. One change per PR is easier to review and to undo.
- Run `npm run check` before you push. CI runs it too.
- Don't add npm dependencies. If you think one is needed, open an issue first.
- Glazecode promises it only talks to the endpoints the user configured. Anything that adds a network request needs a line in [SECURITY.md](SECURITY.md).

## Questions

Ask in [Discussions](../../discussions). Bugs go in [Issues](../../issues).
