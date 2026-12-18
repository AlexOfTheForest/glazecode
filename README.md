<p align="center">
  <img src="build/assets/icon_512.png" width="96" alt="Glazecode">
</p>

<h1 align="center">Glazecode</h1>
<p align="center"><b>Your editor. Your models. Nothing hidden.</b></p>
<p align="center">
  A free, open-source AI code editor for Windows, macOS and Linux that runs on <i>your own</i> models:<br>
  Ollama, LM Studio, llama.cpp, vLLM, a server in your closet, or any compatible API.
</p>
<p align="center">
  <a href="../../actions/workflows/release.yml"><img alt="Build" src="../../actions/workflows/release.yml/badge.svg"></a>
  <a href="../../actions/workflows/codeql.yml"><img alt="CodeQL" src="../../actions/workflows/codeql.yml/badge.svg"></a>
  <a href="../../releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/AlexOfTheForest/glazecode?color=a585f2"></a>
  <a href="../../releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/AlexOfTheForest/glazecode/total?color=a585f2"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-informational"></a>
  <a href="https://ko-fi.com/AlexOfTheForest"><img alt="Support on Ko-fi" src="https://img.shields.io/badge/Ko--fi-support-ff5e5b?logo=kofi&logoColor=white"></a>
</p>

<p align="center">
  <a href="https://alexoftheforest.github.io/glazecode/"><img src="docs/preview.gif" width="760" alt="Glazecode: describe a page, the Agent writes it on a local model, and a live preview opens"></a><br>
  <sub>Recorded in the app on qwen2.5-coder 7B, running on the same PC. <a href="https://alexoftheforest.github.io/glazecode/">Watch the full film (1:10, with music)</a></sub>
</p>

<p align="center">
  <img src="docs/demo-commands.gif" width="760" alt="Glazecode writes tests for a Python file, asks to run them with a plain explanation, reads the failure, fixes the bug and runs the tests again until they pass"><br>
  <sub>Any language: it writes tests, says what each command does before it runs, reads the failure and fixes the code. Same 7B model.</sub>
</p>

<p align="center">
  <a href="../../releases/latest"><b>Download</b></a> (Windows, macOS, Linux) &nbsp;·&nbsp;
  <a href="https://alexoftheforest.github.io/glazecode/">Website</a> &nbsp;·&nbsp;
  <a href="#connect-your-model-2-minutes">Connect a model</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

---

## Why

I loved what AI code editors could do. Then, bit by bit, corporate greed took it away: the good parts moved
behind subscriptions, "Pro" tiers and usage limits. So I built the editor I wanted, and I made it free.

I'm a student, and I build Glazecode on my own, next to my studies and a job. There's no company and no team behind it.
That keeps it honest and quick: small fixes ship fast, bigger features take longer. If something breaks,
[open an issue](../../issues/new/choose). I read every one.

Other AI editors let you use your own model only on a paid plan, route your code through
their servers, or don't show you what they send. Glazecode makes three promises:

| | |
|---|---|
| **Your model, always free** | Bring-your-own-model is the *only* mode. No account, no subscription, no "Pro" tier. |
| **Nothing hidden** | Every request the AI makes is shown in the **AI Traffic Log**: URL, headers (keys redacted), the full prompt *including the system prompt*, and the full response. A copy is saved as `requests.jsonl` on your PC. |
| **No middleman** | Your code and prompts go **only** to the endpoint you configure. Telemetry is off (inherited from VSCodium). If you turn on *Help improve Glazecode* (off by default), it also sends anonymous daily counts of which automatic repairs ran: never code, prompts or names ([PRIVACY.md](PRIVACY.md)). |
| **Checkable, not just claimed** | Built in public by GitHub Actions, checksums and signed build provenance on every release, zero npm dependencies in what you download. (The optional Copilot add-on is fetched only if you pick Copilot, with pinned checksums.) See [SECURITY.md](SECURITY.md) for the full list of network requests and how to verify a download. |

## Install (Windows 10/11, x64)

1. Download **`Glazecode-Setup-x64-<version>.exe`** from [Releases](../../releases/latest).
2. Run it. It installs for your user only (no admin prompt) and adds a Start menu entry, plus an optional desktop icon and "Open with Glazecode" in the right-click menu.

Prefer not to install? Grab the **portable zip**, unzip it anywhere, and run `Glazecode.exe`. Your settings stay in the `data` folder next to it.

**Is it safe?** Check it yourself in 30 seconds. Compare the file's hash with `SHA256SUMS.txt` from the release, and confirm GitHub built it from this repo:

```powershell
Get-FileHash .\Glazecode-Setup-x64-0.1.0.exe
gh attestation verify .\Glazecode-Setup-x64-0.1.0.exe --repo AlexOfTheForest/glazecode
```

If Windows shows *"Windows protected your PC"*, that's because the download is new and not yet code-signed, not because something is wrong. Details in [SECURITY.md](SECURITY.md#about-the-windows-smartscreen-warning).

## Install (macOS)

1. Download **`Glazecode-darwin-arm64-<version>.dmg`** for Apple Silicon (M1 and later) or **`Glazecode-darwin-x64-<version>.dmg`** for Intel Macs from [Releases](../../releases/latest).
2. Open it and drag **Glazecode** into **Applications**.
3. The first time only: Glazecode isn't signed with a paid Apple developer account yet, so macOS won't open it with a double-click. Open it once from **System Settings → Privacy & Security → Open Anyway** (on macOS 14 and older, right-click Glazecode in Applications and choose **Open**). After that it opens normally.

## Install (Linux, x64)

- **Ubuntu, Debian, Mint:** download **`glazecode_<version>_amd64.deb`** and install it with `sudo apt install ./glazecode_<version>_amd64.deb`. Glazecode then appears in your app menu, and `glazecode` works in a terminal.
- **Any other distribution:** download **`Glazecode-linux-x64-<version>.tar.gz`**, unpack it anywhere and run `./Glazecode/glazecode`.

GitHub Copilot works only in the Windows version for now; everything else works the same, including models on your own computer with [Ollama](https://ollama.com/download).

## Updates

Glazecode checks for a new version a few seconds after every start. When one is out, you see it right away: a **New version available** strip with an **Update** button at the top of the chat, a badge on the chat icon, an **Update to x.y.z** button at the left of the status bar, and a card on the home screen. One click downloads the installer from this repo's GitHub Releases, **verifies its SHA-256**, closes Glazecode, installs, and reopens it. Unsaved work is restored. It works the same on Windows, macOS and Linux (since 0.6.0). With the `.deb`, your system asks for your password. The Windows portable version, and copies from Flathub or the AUR, open the release page or update through their own store instead. Nothing installs without your click, and you can turn update checks and notices off in Settings → App → **Check for updates and show them**.

## Connect your model (2 minutes)

**Easiest:** open Glazecode → **Set up AI** (Home, the status bar, or Settings → AI setup) → **Check my PC**.
Glazecode looks at your memory, graphics card and free space and tells you honestly what runs well.
One click installs [Ollama](https://ollama.com) (its installer must be signed by Ollama), downloads the model and connects it.
Low on space? Click **Use another drive…** to keep the models on a different disk; models you already downloaded are moved for you.
If your PC is too weak for local AI, it says so and offers cloud providers instead (OpenRouter, Anthropic, OpenAI, Google Gemini, xAI Grok, Groq, Mistral, GitHub Models, DeepSeek). These need an API key from the provider and are paid per use or have a free tier. **GitHub Models** only needs a GitHub account (free with daily limits; GitHub Copilot plans get higher limits).

**Want it free without a strong PC?** Pick **OpenRouter** in Set up AI and paste a [free key](https://openrouter.ai/keys). There is no model to choose: Glazecode always uses the best free model, going by the test results OpenRouter publishes, and switches by itself when one is busy or gone. Models that cost money are never used. OpenRouter allows 50 free requests a day for all free models together, so suggestions while you type are off. The companies behind free models may keep what you send or learn from it, so don't use them for private code.

**Already pay for ChatGPT?** Click **Continue with ChatGPT** in Set up AI and sign in on OpenAI's own page. Glazecode then uses your Plus, Pro, Business or Go plan instead of an API key, through OpenAI's [sign-in for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source). Glazecode never sees your password, the sign-in is kept in the Windows Credential Manager, and requests count toward the same limits as ChatGPT and Codex. OpenAI still calls this a preview.

**Have GitHub Copilot?** It's free for students with the [GitHub Student Developer Pack](https://education.github.com/pack). Click **Set up Copilot** in Set up AI: Glazecode downloads GitHub's official Copilot add-on once (about 95 MB, checked against pinned checksums), signs in with your GitHub account, and lets you pick from your plan's models. Each message counts as one request on your Copilot plan, so suggestions while you type are turned off for Copilot (and for ChatGPT plans).

A Claude Pro or Max plan can't be used this way: Anthropic doesn't allow other apps to use it, so Claude needs an API key.

Connect as many as you like: the model menu under the chat box lists every model from every server you connected, so you can switch with one click.

**By hand, free and local with Ollama:**

```powershell
ollama pull qwen2.5-coder:7b      # chat + edits
ollama pull qwen2.5-coder:1.5b    # fast autocomplete
```

Open Glazecode → **Connect model** (on the home screen or the status bar) → *Ollama* → pick the models. Done.

Other options in the same dialog: **LM Studio**, **llama.cpp server**, **any OpenAI-compatible URL** (vLLM, LocalAI, a GPU box on your LAN, OpenRouter, Groq…), or **Anthropic-compatible** APIs.
API keys and the ChatGPT and Copilot sign-ins are stored in the Windows Credential Manager, never in settings files or logs.

## Features

| | Shortcut | |
|---|---|---|
| **Chat** | `Ctrl+L` | Ask about the open file or selection. A chip shows exactly what will be attached; click it to exclude. `+ file` attaches more. Code blocks have **Copy / Insert / Apply**. |
| **Agent, Ask, Team** | mode menu | **Agent** builds and edits files, **Ask** only answers, **Team** lets several AIs share the work: a planner, builders and a reviewer, each on the model you choose. |
| **Websites** | Agent mode | Describe a site and it's planned and built one section at a time, with a live preview. The footer gets a small "Made with Glazecode" link; turn it off in Settings → Building, or just delete the line. |
| **Any language** | Agent mode | Python, Rust, Go, C#, Java, C and C++, Node, PHP, Ruby, Kotlin, Swift, Dart, Lua, shell and more. Glazecode sees what the project is written in, checks the code with the real compiler when it's installed and lets the AI fix what fails. Missing packages are added for you. **Run** (or `/run`) starts the program in its own terminal tab, where you can type its input or arguments; if it crashes, **Fix it** hands the error to the AI. |
| **Game engines** | Agent mode | Unity, Unreal Engine, Godot and Roblox (Rojo) projects: scripts go where the engine expects them, in its style, and the files the engine owns (`.meta`, scenes, `Library/`, `.uasset`) are never touched. |
| **Big projects** | Agent and Ask | When a project is too big for the model, the code the request is about comes in full, the rest as a map of what each file declares, and the model can read and search more before it changes anything. Moves, renames and deletes are done for you, and *undo all* brings everything back. |
| **Existing projects** | Agent mode | The AI reads the code, plans bigger changes step by step and changes only the lines it needs. Then your project's own tests or check script show whether it works, and it fixes what fails. |
| **Understands weak requests** | Agent mode | "make it better" is enough to start: the AI first works out what you mean and shows it. Only when a wrong guess would waste the work, it asks up to 3 short questions with buttons. `/think` lets it think longer on hard problems. |
| **Checks its own work** | Agent mode | It opens a finished page in your browser without a window, shows you how it looks on a computer and a phone, and repairs errors it finds there. A model that can see gets the pictures too. Examples in your request ("node app.js add milk" adds one) are tried on a copy of your project, and a program without tests is started once, both with your OK. |
| **Knows your packages** | Agent mode | It reads the documentation of the exact version installed in your project, so it invents fewer functions. |
| **Remembers** | `/memory` | Short notes about your project, kept in a file in the project that you can read and change. |
| **Go back** | `/restore` | A restore point before every request that changes files, also after a restart. |
| **Pictures** | `+ picture` | Paste, drop or pick a screenshot, for models that can see. |
| **Runs commands** | Agent mode | The AI can ask to run tests, install a package or use git. Each command waits in the chat for **Run** or **Skip**, its output shows as it runs and goes back to the AI, which fixes what failed. Risky ones are marked. Commands you trust can run without asking (`glazecode.agent.allowedCommands`). |
| **Project rules** | `/rules` | Write `.glazecode/rules.md` once ("Unity 2022, new Input System", "tests with pytest") and the AI follows it in every chat, plan and `Ctrl+I` edit. `AGENTS.md`, Cursor's `.cursorrules` and `.cursor/rules/`, and Copilot's instructions work too. |
| **Your own agents** | Settings → Agents | Give an agent a name, instructions and its own model, then pick it from the mode menu. |
| **Slash commands** | type `/` | `/compact` summarizes a long chat so the model keeps the thread, `/run` starts the program, `/rules` opens the project's rules for the AI, plus `/restore`, `/memory`, `/think`, `/clear`, `/ask`, `/agent`, `/team`, `/model`. |
| **GitHub** | sidebar | Like GitHub Desktop, built in: sign in, publish a project as a private or public repository, and push your changes with one click. Git doesn't have to be installed. Secrets such as `.env` are never uploaded. |
| **Extensions** | Settings → Extensions | Make your own: a working starter, one-click install, share it as a file or on Open VSX. Extensions can add agents and `/commands` to the chat. Find other people's with the `glazecode` tag. |
| **First start** | | Pick your language (13 languages) and take a short tour, or skip it. |
| **Edit with AI** | `Ctrl+I` | Select code, describe the change, review a side-by-side diff. `Ctrl+Enter` accepts, `Ctrl+Backspace` rejects. With no selection it generates code at the cursor. |
| **Autocomplete** | as you type | Ghost-text completions using fill-in-the-middle (best with coder models), falling back to chat mode automatically. Toggle from the status bar. |
| **Traffic log** | status bar → eye | Every request and response, live. |
| **Home screen** | | Recent projects, model status, shortcuts. |
| **Glazecode Dark** | | Its own look: warm graphite and one violet accent, hairline borders, monospace labels, quiet floating menus, top activity bar. |

Everything else you'd expect from a modern editor (extensions from [Open VSX](https://open-vsx.org), Git, terminal, debugger, language servers) comes from the open-source VS Code core.

## How it's built

Glazecode is built the same way Cursor and other forks are: the open-source VS Code core, rebranded, with the AI built in.

```
VSCodium release (MIT, telemetry-free build of Code - OSS)
  + build/patch-app.js       → new name, icon, data folder; VSCodium auto-updates switched off
  + build/workbench.css      → UI polish (radii, shadows, spacing)
  + ai/                      → built-in "glazecode-core" extension: AI, theme, home screen
  + build/installer.iss      → Inno Setup installer
  = dist/Glazecode-Setup-x64-<ver>.exe  and  …-portable.zip
```

The AI code in `ai/src` is plain JavaScript with **zero dependencies** (just `fetch`), about 10,000 lines. The one exception is opt-in: GitHub's Copilot SDK, downloaded on first use for people who pick Copilot (`ai/src/copilot.js`). You can read all of it in a weekend:

| File | What it does |
|---|---|
| `providers.js` | The only code that talks to a model. OpenAI-compatible + Anthropic streaming, FIM, model listing. |
| `openrouter.js` | Picks the best free model on OpenRouter and what to do when one fails. |
| `log.js` | The traffic log. Every call in `providers.js` goes through it. |
| `chat.js` + `media/chat.*` | Chat panel. |
| `edits.js` | Small changes to existing files: finds the lines to replace, and never guesses. |
| `proof.js` | Tries the examples from your request on a copy of the project, finds its tests or check script. |
| `rename.js` | Renames a function or file everywhere it is used, exactly and without the AI. |
| `calls.js` | Knows which function calls which, and finds imports that lead nowhere after a change. |
| `plan.js` | Turns a request into a brief, a question or a plan. |
| `eyes.js` | Takes pictures of a finished page with the browser on your PC. |
| `docs.js`, `memory.js` | Documentation of installed packages, and notes about a project. |
| `restore.js` | Restore points on disk. |
| `modelinfo.js` | How much a model can read and whether it sees pictures. |
| `inlineEdit.js` | `Ctrl+I` edits and "Apply" from chat, shown as a diff. |
| `autocomplete.js` | Ghost-text completions. |
| `setup.js` | "Connect model" flow, first-run look. |
| `home.js` + `media/home.*` | Home screen. |
| `updater.js`, `selfinstall.js` | Update check + verified one-click install. |

## Make an extension

Settings → **Extensions** → **New extension** creates a small working extension and opens it.
Everything the editor's extension API offers works, plus a few things just for the chat:

```js
const glaze = await vscode.extensions.getExtension('glazecode.glazecode-ai').activate();
context.subscriptions.push(
  glaze.registerAgent({ name: 'Docs writer', mode: 'ask', instructions: 'Write clear docs for the code I show you.' }),
  glaze.registerCommand({ name: 'summary', description: 'Summarize the project', run: (args) => `Summarize this project ${args}` }),
);
```

**Install my extension** packs it into a `.vsix` and installs it. Share that file, or publish it on [Open VSX](https://open-vsx.org) with the `glazecode` keyword so other people find it under **Find extensions**.

## Build it yourself

Requirements: Windows, [Node.js 20+](https://nodejs.org), and [Inno Setup 6](https://jrsoftware.org/isinfo.php) for the installer (`winget install JRSoftware.InnoSetup`). There's no `npm install`: the project has no dependencies.

```powershell
npm run check        # self-test, about a minute
node build/score.js --list   # real tasks to measure a model with, see build/score.js
npm run build        # downloads VSCodium (verified by SHA-256), patches it, builds dist/
```

`npm run build:portable` skips the installer. The VSCodium base version is pinned in `brand.json`. If your folder path is long, build somewhere short with `build/build.ps1 -OutDir C:\gc` (Windows has a 260-character path limit).

To preview the chat and home UIs in a browser while designing, run `node dev/serve.js`.

**Code signing (optional):** add the repository secrets `SIGN_CERT_PFX_BASE64` and `SIGN_CERT_PASSWORD`, and releases are signed automatically. That removes the SmartScreen warning over time. Free options for open-source projects include [SignPath Foundation](https://signpath.org).

**Releasing:** bump `version` in `brand.json`, then push a tag such as `v0.2.0`. GitHub Actions builds the Windows installer and portable zip, the macOS disk images, the Linux `.deb` and `.tar.gz`, and one `SHA256SUMS.txt`, attests their provenance, and publishes a Release. Everyone sees it the next time they open Glazecode (or within 6 hours if it's already open).

**Renaming:** the product name, data folder, GitHub repo and installer ID all come from `brand.json`.

## Roadmap

Each of these has an [open issue](../../issues). Comment on one if you'd like to pick it up.

- [x] Codebase indexing with a local embedding model
- [ ] Glazecode Light theme
- [x] macOS and Linux builds
- [ ] Build from Code - OSS source for deeper UI changes
- [ ] `winget install glazecode`

## Support Glazecode

Glazecode is free: no paywall, no ads, no account, and no paid referrals, so no provider pays to be suggested.
It's made by one student in their spare time, so support goes straight into more hours on it.
If it helps you, you can support it on [Ko-fi](https://ko-fi.com/AlexOfTheForest)
(also the **Sponsor** button at the top of this repo, which goes to Ko-fi, or Settings → App → Support Glazecode in the app).
A star on this repo helps too: it's how other people find it.

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Built on [VSCodium](https://github.com/VSCodium/vscodium) and [Code - OSS](https://github.com/microsoft/vscode) (both MIT).
Not affiliated with Microsoft, VSCodium or Cursor. Provider logos in the AI setup come from [Simple Icons](https://simpleicons.org) (CC0) and are trademarks of their owners.
