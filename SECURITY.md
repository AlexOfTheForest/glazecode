# Security

Glazecode is a code editor that can read your code and send it to an AI model, so you should be able to check, not just trust, what it does. This page lists everything it does and how to verify it yourself.

## What Glazecode sends over the network

**Requests Glazecode itself makes.** Every one of these is shown in *Glazecode: Show AI Traffic Log*.

| When | Where | What | Turn off |
|---|---|---|---|
| You chat, edit, or autocomplete | **The model endpoint you configured**, and nowhere else | Your prompt, the file/selection shown in the chat chips, the system prompt | Don't connect a model / `glazecode.autocomplete.enabled` |
| Team mode, or an agent with its own model | **The servers you connected and picked for that role** (Settings → Agents) | The same as a chat, sent to that server | Leave the roles on "The model in use" |
| You use the GitHub panel | `api.github.com` | Your GitHub sign-in, and on Publish/Push the project files listed in the panel (never `.env`, keys, `node_modules` or files in `.gitignore`) | Don't sign in to GitHub |
| You click **Continue with ChatGPT** | `auth.openai.com` in your browser, then a one-time code back to `127.0.0.1` on your own PC | Sign-in happens on OpenAI's page; Glazecode only gets a token for your plan | Don't sign in |
| You use your ChatGPT plan as your AI | `api.openai.com/v1/responses` and `auth.openai.com` (to renew the sign-in every hour) | The same as a chat, with `store: false` | Sign out in Settings → AI setup |
| You click **Set up Copilot** (once) | `registry.npmjs.org` | Downloads GitHub's official Copilot add-on: `@microsoft/copilot-sdk` 2.0.12, its Windows runtime and 3 small helper packages, about 95 MB. Each file is checked against a SHA-512 that is written into Glazecode's code, so a changed file is never used | Don't set up Copilot |
| You use GitHub Copilot as your AI | GitHub's servers (`api.githubcopilot.com`, `api.github.com`), **sent by GitHub's Copilot add-on**, not by Glazecode | The same as a chat, signed in with your GitHub account | Stop using Copilot in Settings → AI setup |
| You connect OpenRouter | `openrouter.ai` | Once, your key, to check that it works. Then the list of models every hour while you use them, and the same as a chat. On **best-free-auto** only models with a price of 0 are used. The companies behind free models may keep what you send or train on it: you choose in OpenRouter's [privacy settings](https://openrouter.ai/settings/privacy) | Pick another provider |
| You pick GitHub Models as your AI | `models.github.ai` | The same as a chat | Pick another provider |
| The first start, if you pick a language other than English | `open-vsx.org` | Downloads that language's menu pack | Pick English, or skip it |
| You open "Connect model", the home screen shows model status, or you chat with a model for the first time after a start | Your endpoint's `/models` (Ollama: `/api/show`), to learn how much text the model can read and whether it sees pictures | The model's name | Don't connect a model |
| You add a picture to a message, or a finished page is checked by a model that can see | **The model endpoint you configured** | The pictures. The traffic log shows their size instead of their content | Don't add pictures / `glazecode.agent.look` |
| The AI needs the documentation of a package that isn't installed, **only if you turned this on** | `registry.npmjs.org` or `pypi.org` | The package's name | `glazecode.docs.online` (off by default) |
| A few seconds after every start, then every 6 hours | `api.github.com/repos/<this repo>/releases/latest` | A plain GET, no identifiers | `glazecode.update.checkAutomatically: false` |
| You click **Update and restart** | `github.com` release assets of this repo | Downloads the version for your system + `SHA256SUMS.txt` | Don't click it |

**Requests made by the editor core (VSCodium), the same as in VSCodium:**
- The extension marketplace ([Open VSX](https://open-vsx.org)) when you browse extensions, and periodically to check installed extensions for updates (`extensions.autoCheckUpdates`).
- Whatever *you* do: git push/pull, extensions you install, URLs you open.

**Websites Glazecode builds for you** load a few things from public servers when you (or your visitors) open them, like most websites do:
- their fonts from Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`)
- with npm: `react`, `react-dom`, `lucide-react`, `tailwindcss`, `@tailwindcss/vite`, `vite` and `@vitejs/plugin-react` from the npm registry on `npm install`, as listed in the project's `package.json`
- without npm: Tailwind from `cdn.jsdelivr.net` and the lucide icons from `unpkg.com`

That is code in your project, not something Glazecode does in the background: you can change or remove any of it.

**What is never sent:** telemetry, crash reports, an account ID, or your code to anyone except your own model endpoint. Telemetry is compiled out of VSCodium, and Glazecode sets `enableTelemetry: false` (see `build/patch-app.js`). The one exception is *Help improve Glazecode* (`glazecode.shareCounts`, off by default): if you turn it on, Glazecode sends anonymous daily counts of which automatic repairs and checks ran, with no id, code, prompts or names. [PRIVACY.md](PRIVACY.md) shows exactly what is sent and `ai/src/stats.js` does it.

**API keys** are stored in Windows Credential Manager (VS Code `SecretStorage`). They are never written to settings, and they are redacted in the traffic log (`build/check.js` tests this). **GitHub Copilot** runs GitHub's own runtime (`copilot-runtime.exe`, signed by GitHub) as a separate process. Glazecode starts it with its tools, memory and cross-session store off, with Copilot's own telemetry switched off (`COPILOT_TELEMETRY_DISABLED=true` and `telemetryEnabled: false`), and with a clean environment so no other tokens from your PC reach it. The traffic log shows every prompt Glazecode hands to Copilot and every answer, but the runtime's own HTTPS requests to GitHub happen inside GitHub's code, so they don't appear there. GitHub's servers still see your requests, as with any cloud model. The add-on lives in Glazecode's own storage folder; **Stop and remove the add-on** deletes it.

The same goes for the **ChatGPT sign-in**: its tokens live only in the Credential Manager, the traffic log shows token requests without the codes or tokens, and signing out revokes the sign-in at OpenAI.

## What Glazecode does on your PC

- **Files:** chat answers are written into one project folder (the open folder, or a new one in `Documents\Glazecode Projects`). Paths outside that folder are refused. Every change can be reviewed (diff) and undone.
- **Commands:** for npm projects the AI creates (for example Vite + React), Glazecode runs `npm install` and `npm run dev` in a visible terminal tab. `npm install` downloads the packages listed in the project's `package.json` from the npm registry. Turn this off with `glazecode.agent.autoRun`. The Run button and `/run` start the project's program with its language's usual command (`python main.py`, `cargo run` and so on).
- **Commands the AI writes** (tests, installing a package, git) are shown in the chat and run only after you click **Run** on each one, in the project folder, with their output shown as they run. Commands marked *careful* (deleting folders, force-pushing, piping a download into a shell, installing something for the whole PC and similar) always wait for a click. You can let commands you trust run without asking with `glazecode.agent.allowedCommands` (for example `npm test`), or turn the feature off with `glazecode.agent.commands`. In Restricted Mode no command runs.
- **Preview:** a small web server bound to `127.0.0.1` (not reachable from other machines) serves the project folder to the preview panel.
- **Looking at pages:** when a page is finished, Glazecode opens it from `127.0.0.1` in the browser that is already on your PC, without a window and with an empty profile (no sign-ins, no history), to take two pictures. Like the preview, the page can load what it links to. Turn it off with `glazecode.agent.look`.
- **Starting programs after a change:** when a project has no tests, Glazecode offers to start the program to see if it works. That waits for your click like every other command. A server runs in a temporary copy of the project and gets a few test requests from your own PC (`127.0.0.1`), nothing leaves it. Examples written in your request are tried in such a copy too.
- **Restore points:** before a request changes a file, the old version is copied to Glazecode's local storage (the last 30 requests per project), so `/restore` can bring it back.
- **Project memory:** short notes in `.glazecode/memory.md` inside the project. The chat shows every note the AI adds. Anything that looks like a password or key is left out.
- **Chat history** is kept in Glazecode's local storage so a closed window can be continued. "New chat" clears it.

## How releases are made

- Every release is built by GitHub Actions from the tagged commit ([`.github/workflows/release.yml`](.github/workflows/release.yml)). No binaries are uploaded by hand.
- The VSCodium base version is pinned in [`brand.json`](brand.json), and its download is checked against VSCodium's published SHA-256 before use.
- Each release includes **`SHA256SUMS.txt`** and a signed **build provenance attestation** (Sigstore), which proves the files were built by this repository's workflow.
- [CodeQL](.github/workflows/codeql.yml) scans the code on every push. Dependabot keeps the build tools up to date.
- **Zero npm dependencies**, at runtime or build time. The AI code (`ai/src`) uses only Node built-ins and `fetch`. The one build tool, Electron's [`rcedit`](https://github.com/electron/rcedit) (sets the exe icon), is downloaded from its official release and pinned by SHA-256 in [`build/build.ps1`](build/build.ps1).

## Verify a download

```powershell
# 1. The checksum matches the published SHA256SUMS.txt
Get-FileHash .\Glazecode-Setup-x64-0.1.0.exe -Algorithm SHA256

# 2. It was built by this repository's GitHub Actions workflow (needs the GitHub CLI)
gh attestation verify .\Glazecode-Setup-x64-0.1.0.exe --repo AlexOfTheForest/glazecode
```

The built-in updater does step 1 automatically and refuses any installer that doesn't match. If your current Glazecode is code-signed, it also refuses an installer signed by anyone else.

On macOS and Linux the new version is unpacked and checked next to the old one, and the two change places after Glazecode has closed (`ai/src/selfinstall.js`). If that fails, the old one goes back. For the `.deb`, your system's package manager does the installation and asks for your password in its own window: Glazecode never sees it.

## About the Windows SmartScreen warning

Until releases are signed with a code-signing certificate, Windows may show *"Windows protected your PC"* for a new download. That warning means the file is new and unsigned; it doesn't mean the file is unsafe. To be sure, run the two checks above and then click *More info → Run anyway*. Once releases are signed (see `SIGN_CERT_PFX_BASE64` in the release workflow), the warning goes away as the publisher builds reputation.

## Reporting a vulnerability

Please **don't** open a public issue. Use GitHub's private reporting: **Security → Report a vulnerability** on this repository. You'll get a reply within 7 days. Fixes ship as a new release, and the in-app updater offers it to everyone.
