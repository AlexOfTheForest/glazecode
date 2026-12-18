# Working on Glazecode

Glazecode is VSCodium with its own name and a built-in AI extension. Almost all work happens in `ai/`.
It is plain JavaScript (CommonJS in `ai/src`, browser scripts in `ai/media`) with no npm dependencies and no build step.

## Where things are

- `ai/src/chat.js`: the chat and the Agent loop. `send` takes a message, `makePlan`/`runStep`/`advancePlan` build step by step, `answer` gets one answer and acts on it, `verify`/`collectErrors` check and repair, `prove` runs the project's own tests, `askCommands` runs commands.
- `ai/src/agent.js`: writes files live while an answer streams in, diffs, undo. `ai/src/edits.js`: SEARCH/REPLACE edits.
- `ai/src/files.js`: the rules the model gets, what it sees of a project (`projectSnapshot`), READ and SEARCH.
- `ai/src/plan.js`: when to plan, how a weak request is turned into a brief or a question, and the planner's prompts. `ai/src/langs.js`: languages, compilers, how to run a program.
- `ai/src/providers.js`: the only file that talks to a model. `openrouter.js`, `chatgpt.js`, `copilot.js`, `localai.js` belong to it.
- `ai/src/modelinfo.js`: how much a model can read, whether it sees pictures and whether it is small (a small one gets other rules). `docs.js`: documentation of installed packages (`DOCS name topic`). `memory.js`: notes about a project.
- `ai/src/calls.js`: which function calls which, and imports that lead nowhere after a change.
- `ai/src/rename.js`: renames a function or file everywhere without the AI, when every use is clear.
- `ai/src/proof.js`: the examples from the request, tests and trial starts. `eyes.js`: pictures of a finished page. `restore.js`: restore points on disk.
- `ai/src/website.js`: the website builder. `ai/src/hints.js`, `autofix.js`: repairs without or with little AI.
- `ai/src/settings.js`, `home.js`, `welcome.js` with `ai/media/*`: the screens. Settings are declared in `ai/package.json`.
- `ai/themes/`: colour themes. `build/`: build scripts, the self-test `check.js`, `agent-run.js` (the Agent without the editor) and `score.js` (the scoreboard: real tasks on a real model).

## Rules

- 2 spaces, single quotes, semicolons. Comments in plain English that say why.
- Never add an npm dependency.
- A new command or setting goes into `ai/package.json` and into the code that reads it.
- Text the user sees is short and simple, without technical words.
- Nothing is sent anywhere except to the model the user connected. A new network request also needs a line in SECURITY.md.
- Commands the AI wants to run always need the user's OK unless they allowed them. Never weaken that.
- New behaviour gets a test in `build/check.js`, written like the ones next to it.
- `npm run check` must print "All checks passed".
- Never change `brand.json` versions, `packaging/` or `dist/` unless the request is about a release.
