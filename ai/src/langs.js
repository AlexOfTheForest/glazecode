// Programs that aren't websites: which language a request or a project uses, what the model needs to know to set
// one up, and how Glazecode checks and runs it with the compilers already installed on this PC.
// Nothing here installs a compiler. A check only compiles; the program itself runs when you press Run.
'use strict';
const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const WIN = process.platform === 'win32';

/** Code and project files a project may hold: shown to the model, kept by undo and found in error messages. */
const CODE_EXT = [
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'json', 'vue', 'svelte', 'md', 'txt',
  'py', 'pyw', 'go', 'mod', 'rs', 'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'cs', 'csproj', 'sln', 'fs', 'fsproj', 'java', 'kt', 'kts',
  'gradle', 'xml', 'php', 'rb', 'swift', 'dart', 'lua', 'sh', 'bash', 'ps1', 'bat', 'cmd', 'sql', 'toml', 'yaml', 'yml', 'ini', 'cfg',
  'r', 'jl', 'scala', 'ex', 'exs', 'hs', 'zig', 'pl', 'gd', 'csv', 'properties', 'svg',
];
const CODE_RE = new RegExp(`\\.(?:${CODE_EXT.join('|')})$`, 'i');
const NAMED = ['Makefile', 'Dockerfile', 'Gemfile', 'Procfile', 'Rakefile', 'CMakeLists.txt'];
/** A file worth reading as code: by its extension, or one of the usual files without one. */
const isCode = (rel) => CODE_RE.test(rel) || NAMED.includes(path.posix.basename(String(rel).replace(/\\/g, '/')));

// "in rust", "with java", "a go program", "rust cli": a short, ambiguous name only counts next to such words
const BEFORE = '(?:in|with|using|use|written in|program(?:med)? in|code[ds]? in|port(?:ed)? to|rewrite (?:it )?in|v|vo|na|mit|in der|w|en|em|con|avec|auf|pomocou|pomocí)\\s+';
const AFTER = '\\s+(?:program\\w*|app|apps|application|aplik\\w*|anwendung|cli|tool|script|skript|server|code|project|projekt|game|spiel|hr[aui]|backend|api|library|bot|crate|module|package|class|function|version|calculator|todo|quiz|scraper|parser|compiler|interpreter|service|binary|console|terminal)\\b';
const near = (word) => new RegExp(`\\b${BEFORE}${word}(?![\\w#+])|(?:^|[^\\w#+])${word}${AFTER}`, 'i');

// One entry per language. tools: commands to try, the first that answers with `ok` is used.
// check/prepare/run get { root, tool, files } and give [command, ...args] lists; parse turns compiler output into "file:line message".
const LANGS = [
  // game engines first: a Unity project also has .csproj files, an Unreal one .cpp files
  {
    id: 'unity', name: 'Unity', engine: true, ext: ['cs', 'shader', 'hlsl', 'uss', 'uxml'], markers: ['ProjectVersion.txt', /\.unity$/],
    ask: /\bunity\s*(?:3d|2d|engine|game|project|scripts?|editor|assets?|package|c#)\b|\b(?:in|for|with|using|into)\s+unity\b|\bmonobehaviour\b|\bscriptableobject\b/i,
    tools: [['dotnet']], version: ['--version'], ok: /^\d+\.\d+/,
    install: 'https://unity.com/download',
    rules: [
      'Unity project (C#): scripts go in Assets/Scripts/ (or the folder the project already uses), one MonoBehaviour or ScriptableObject per file with the class named like the file. Editor-only code goes in an Editor/ folder.',
      'Never write or change .meta files, scenes (.unity), prefabs, materials or anything in Library/, Temp/, Logs/ or ProjectSettings/: Unity makes and owns them.',
      'Settings the designer tweaks are [SerializeField] private fields with [Header]/[Tooltip]. Cache GetComponent in Awake, use events or coroutines instead of polling in Update, physics in FixedUpdate. Use the new Input System only if Packages/manifest.json has it.',
      'Unity compiles the scripts itself: after the files, say in two or three lines what to do in the editor (which object gets the component, which fields to fill, what to press Play for).',
    ],
    check: ({ files }) => { const p = files.find((f) => /^Assembly-CSharp\.csproj$/.test(f)); return p ? ['dotnet', 'build', p, '-nologo', '-v', 'q', '-clp:NoSummary'] : null; },
    parse: (out, root) => lineErrors(out, root, /^\s*(.+?\.cs)\((\d+),(\d+)\): (error \w+: .+?)(?: \[.+\])?$/gm),
  },
  {
    id: 'unreal', name: 'Unreal Engine', engine: true, ext: ['cpp', 'h', 'cs', 'ini'], markers: [/\.uproject$/],
    ask: /\bunreal(?:\s*engine)?\b|\bue[45]\b|\bblueprints?\b/i,
    tools: [],
    install: 'https://www.unrealengine.com/download',
    rules: [
      'Unreal Engine project (C++): code lives in Source/<Project>/ (Public/ headers and Private/ .cpp if the project splits them). Every class gets the <PROJECT>_API macro, UCLASS()/USTRUCT()/UENUM() with GENERATED_BODY(), and its .generated.h include as the last include.',
      'Editor-visible properties are UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "…"), functions Blueprints call are UFUNCTION(BlueprintCallable). Use Unreal types (FString, TArray, TObjectPtr, FVector) and UE_LOG. A new engine module goes into <Project>.Build.cs.',
      'Never write .uasset, .umap or anything in Binaries/, Intermediate/, Saved/ or DerivedDataCache/. Blueprints are binary: write C++ a Blueprint can inherit from or call, and say in a few lines what to do in the editor.',
      'The project compiles in the editor (Live Coding, Ctrl+Alt+F11) or the IDE: say that after the files.',
    ],
  },
  {
    id: 'godot', name: 'Godot', engine: true, ext: ['gd', 'tscn', 'tres', 'gdshader', 'cs'], markers: ['project.godot'],
    ask: /\bgodot\b|\bgdscript\b/i,
    tools: [['godot'], ['godot4']], version: ['--version'], ok: /^4\./,
    install: 'https://godotengine.org/download',
    rules: [
      'Godot 4 project (GDScript): scripts are .gd files next to their scene or in scripts/, starting with extends <node type> (and class_name when others use it). Typed GDScript (var speed: float = 200.0), @export for editor settings, @onready for child nodes, signals instead of polling.',
      'Scenes (.tscn) are text: change one only to attach a script or add a simple node, and keep its [ext_resource] ids and load_steps consistent. Input actions go into project.godot under [input], or say how to add them in Project Settings.',
    ],
    checkEach: (f, tool) => (f.endsWith('.gd') ? [...tool, '--headless', '--check-only', '--script', f] : null),
    run: ({ tool }) => [...tool, '--path', '.'],
    parse: (out, root) => [...out.matchAll(/(?:SCRIPT ERROR|Parse Error):\s*(.+?)\s*(?:\r?\n)\s*at: .*?\((?:res:\/\/)?(.+?\.gd):(\d+)\)/g)].map((m) => `${m[2]}:${m[3]} ${m[1]}`),
  },
  {
    id: 'roblox', name: 'Roblox', engine: true, ext: ['luau', 'lua'], markers: ['default.project.json', /\.rbxlx?$/],
    ask: /\broblox\b|\bluau\b|\brojo\b/i,
    tools: [['rojo']], version: ['--version'], ok: /\d+\.\d+/,
    install: 'https://rojo.space/docs/v7/getting-started/installation/',
    rules: [
      'Roblox game in Luau, kept in files with Rojo: default.project.json maps src/server to ServerScriptService, src/client to StarterPlayer.StarterPlayerScripts and src/shared to ReplicatedStorage. Server scripts end in .server.luau, client scripts in .client.luau, a ModuleScript is a plain .luau that returns a table.',
      'Start files with --!strict and use types. Get services with game:GetService(...). Clients and server talk through RemoteEvents/RemoteFunctions in ReplicatedStorage, and the server checks everything a client sends (never trust the client). Save data with DataStoreService inside pcall.',
      'Without Rojo set up yet, also write default.project.json, and say in two lines how to sync it (rojo serve plus the Rojo plugin in Studio) or where to paste each script in Studio.',
    ],
    check: () => ['rojo', 'build', '-o', WIN ? 'NUL.rbxlx' : '/dev/null.rbxlx'],
    parse: (out) => (/error/i.test(out) ? [out.trim().split(/\r?\n/).slice(-3).join(' ')] : []),
  },
  {
    id: 'lua', name: 'Lua', ext: ['lua'], markers: ['main.lua', 'conf.lua'],
    ask: /\blove2d\b|\bl[öo]ve 2d\b|\blua (?:script|program|game)\b|\b(?:in|with|using) lua\b/i,
    tools: [['love'], ['lua']], version: ['--version'], ok: /LOVE|Lua/i,
    install: 'https://love2d.org/',
    rules: ['Lua project: a LÖVE game is main.lua with love.load, love.update(dt) and love.draw (conf.lua for the window); a plain script is main.lua. Keep modules in their own files and return a table from each.'],
    run: ({ tool }) => (tool[0] === 'love' ? ['love', '.'] : [...tool, 'main.lua']),
    parse: (out, root) => lineErrors(out, root, /^(?:Error: |lua: )?(.+?\.lua):(\d+): (.+)$/gm),
  },
  {
    id: 'python', name: 'Python', ext: ['py', 'pyw'], markers: ['requirements.txt', 'pyproject.toml', 'setup.py', 'Pipfile'],
    ask: /\bpython\b|\bpy(?:game|qt|side)\b|\b(?:flask|django|fastapi|pandas|numpy|tkinter|streamlit|matplotlib|selenium|beautifulsoup|discord\.py)\b/i,
    tools: [['py', '-3'], ['python'], ['python3']], version: ['--version'], ok: /Python 3/,
    install: 'https://www.python.org/downloads/',
    rules: [
      'Python 3 project: the program starts in main.py, with the start under if __name__ == "__main__":. Build the kind of program that was asked for: a command-line app reads input() and prints, with no web server and no window.',
      'Use the standard library where it is enough. Every other package goes in requirements.txt, one name per line; Glazecode installs them into .venv itself, so never tell the user to run pip.',
      'A window (desktop app, simple game): tkinter, which comes with Python. A game with moving graphics: pygame (in requirements.txt).',
      'Only when the user asks for a web app or API: Flask (or FastAPI with uvicorn.run) in requirements.txt, listening on 127.0.0.1 with a fixed port and printing the address; Glazecode opens it in the preview.',
      'More files go next to main.py and are imported by name (import storage), never with relative imports. Ask for input with input() and a clear prompt, and handle wrong input instead of crashing.',
    ],
    prepare({ root, tool }) {
      const req = read(root, 'requirements.txt').split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
      if (!req.length) return [];
      const py = venvPython(root);
      const steps = [];
      if (!fs.existsSync(py)) steps.push([...tool, '-m', 'venv', '.venv']);
      const stamp = path.join(root, '.venv', '.glazecode-requirements');
      if (!fs.existsSync(py) || read(root, path.join('.venv', '.glazecode-requirements')) !== req.join('\n')) {
        steps.push([py, '-m', 'pip', 'install', '--disable-pip-version-check', '-r', 'requirements.txt']);
        steps.push({ done: () => fs.writeFileSync(stamp, req.join('\n')) });
      }
      return steps;
    },
    check: ({ tool }) => [...tool, '-m', 'compileall', '-q', '-x', '[\\\\/](\\.?venv|__pycache__|node_modules)[\\\\/]', '.'],
    run({ root, tool, files }) {
      const entry = ['main.py', 'app.py', '__main__.py', 'run.py'].find((f) => files.includes(f))
        || files.find((f) => /\.pyw?$/.test(f) && !f.includes('/') && /__name__\s*==\s*['"]__main__['"]/.test(read(root, f)))
        || files.find((f) => /\.pyw?$/.test(f));
      if (!entry) return null;
      const py = fs.existsSync(venvPython(root)) ? [venvPython(root)] : tool;
      return [...py, '-u', entry];
    },
    env: { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
    parse(out, root) {
      const errs = [];
      const lines = out.split(/\r?\n/);
      lines.forEach((l, i) => {
        const m = l.match(/^\s*File "(.+?)", line (\d+)/);
        if (!m) return;
        const msg = lines.slice(i + 1, i + 6).find((x) => /^\s*\w*(?:Error|Exception|Warning)\b/.test(x));
        if (msg) errs.push(`${rel(root, m[1])}:${m[2]} ${msg.trim()}`);
      });
      return errs;
    },
  },
  {
    id: 'node', name: 'Node.js', ext: ['js', 'mjs', 'cjs', 'ts'], markers: [],
    ask: /\bnode\.?js\b|\bnodejs\b|\b(?:plain|pure|vanilla|in|with)\s+node\b(?!\s+modules)|\bnode\s+(?:script|app|server|cli|program|backend|api|tool)\b|\bexpress(?:\.js)?\s+(?:server|app|api|backend)\b|\bdiscord\.js\b|\bnpm (?:package|cli)\b/i,
    tools: [['node']], version: ['-v'], ok: /^v\d+/,
    install: 'https://nodejs.org/',
    rules: [
      'Node.js project that runs outside the browser: package.json with "type": "module", a "start" script (for example "node index.js") and every package it imports under "dependencies". Glazecode runs npm install itself; never tell the user to run npm commands.',
      'The program starts in index.js. A web server (Express, or node:http when no packages are wanted) listens on 127.0.0.1 with a fixed port and logs the address; Glazecode opens it in the preview. A command such as "node index.js add milk" gets its words from process.argv.slice(2), does one thing and ends; what has to last is kept in a file. Only a program that asks questions while it runs uses node:readline/promises.',
      'TypeScript only if asked: then "start": "tsx src/index.ts" with tsx and typescript in devDependencies.',
    ],
    prepare({ root }) {
      const pkg = readJson(root, 'package.json');
      const deps = pkg && { ...pkg.dependencies, ...pkg.devDependencies };
      if (!deps || !Object.keys(deps).length) return [];
      const stamp = path.join(root, 'node_modules', '.glazecode-package');
      const want = JSON.stringify(deps);
      if (fs.existsSync(stamp) && read(root, path.join('node_modules', '.glazecode-package')) === want) return [];
      return [['npm', 'install', '--no-audit', '--no-fund'], { done: () => fs.writeFileSync(stamp, want) }];
    },
    checkEach: (f) => (/\.(m|c)?js$/.test(f) ? ['node', '--check', f] : null),
    run({ root, files }) {
      const pkg = readJson(root, 'package.json');
      if (pkg && pkg.scripts && pkg.scripts.start) return ['npm', 'start', '--silent'];
      const entry = [pkg && pkg.main, 'index.js', 'main.js', 'src/index.js', 'app.js', 'server.js'].find((f) => f && files.includes(f));
      return entry ? ['node', entry] : null;
    },
    parse(out, root) {
      const errs = [];
      const m = out.match(/^(.+?\.[mc]?js):(\d+)\r?\n[\s\S]*?^(SyntaxError: .+)$/m);
      if (m) errs.push(`${rel(root, m[1])}:${m[2]} ${m[3].trim()}`);
      return errs;
    },
  },
  {
    id: 'go', name: 'Go', ext: ['go'], markers: ['go.mod'],
    ask: /\bgolang\b|\bgo\.mod\b/i, word: '(?<!\\bto[- ])(?<!\\bthe[- ])go',
    tools: [['go']], version: ['version'], ok: /go version/,
    install: 'https://go.dev/dl/',
    rules: [
      'Go project: go.mod ("module <the folder name>" and "go 1.22") and main.go with package main and func main(). More files in the same folder also use package main.',
      'Standard library unless the user asks for a package; Glazecode runs go mod tidy, which adds the require lines. A web server listens on 127.0.0.1 with a fixed port and prints the address.',
    ],
    prepare({ root, files }) {
      const outside = files.filter((f) => f.endsWith('.go')).some((f) => /^\s*(?:import\s+)?(?:\w+\s+)?"[\w-]+\.[\w.-]+\//m.test(read(root, f)));
      return outside ? [['go', 'mod', 'tidy']] : [];
    },
    check: () => ['go', 'vet', './...'],
    run: () => ['go', 'run', '.'],
    parse: (out, root) => lineErrors(out, root, /^(?:vet: )?(?:\.\/)?([^\s:]+\.go):(\d+):(?:(\d+):)? (.+)$/gm),
  },
  {
    id: 'rust', name: 'Rust', ext: ['rs'], markers: ['Cargo.toml'],
    ask: /\brustlang\b|\bcargo\.toml\b|\b(?:tokio|actix|axum|bevy)\b/i, word: 'rust',
    tools: [['cargo']], version: ['--version'], ok: /^cargo \d/,
    install: 'https://rustup.rs/',
    rules: [
      'Rust project: Cargo.toml ([package] with name, version "0.1.0" and edition "2021", then [dependencies]) and src/main.rs with fn main(). More modules go in src/ and are declared with mod.',
      'Prefer the standard library. A crate goes under [dependencies] with a version you know exists (for example rand = "0.8"); Glazecode builds with cargo, which downloads it.',
      'After print! for a prompt, call std::io::stdout().flush() so it shows before input is read.',
    ],
    check: () => ['cargo', 'check', '--quiet', '--message-format', 'short'],
    run: () => ['cargo', 'run', '--quiet'],
    parse: (out, root) => lineErrors(out, root, /^([^\s:]+\.rs):(\d+):(\d+): (error(?:\[\w+\])?: .+)$/gm),
  },
  {
    id: 'csharp', name: 'C#', ext: ['cs', 'csproj'], markers: [/\.(csproj|sln)$/],
    ask: /(?:^|[^\w])c#|\bc\s?sharp\b|\bdotnet\b|(?:^|\s)\.net\b|\bwinforms\b|\bwpf\b|\basp\.net\b/i,
    tools: [['dotnet']], version: ['--version'], ok: /^\d+\.\d+/,
    install: 'https://dotnet.microsoft.com/download',
    rules: [
      'C# project: <Name>.csproj (Sdk="Microsoft.NET.Sdk", OutputType Exe, TargetFramework net8.0, ImplicitUsings and Nullable enable) and Program.cs with top-level statements. Every further class in its own .cs file.',
      'NuGet packages as <PackageReference> in the .csproj; Glazecode builds with dotnet, which restores them. A Windows window: WinForms with net8.0-windows and <UseWindowsForms>true</UseWindowsForms>.',
    ],
    check: () => ['dotnet', 'build', '-nologo', '-v', 'q', '-clp:NoSummary'],
    run: () => ['dotnet', 'run'],
    parse: (out, root) => lineErrors(out, root, /^\s*(.+?\.cs)\((\d+),(\d+)\): (error \w+: .+?)(?: \[.+\])?$/gm),
  },
  {
    id: 'java', name: 'Java', ext: ['java'], markers: ['pom.xml', 'build.gradle', 'build.gradle.kts'],
    ask: /\b(?:javafx|spring boot)\b/i, word: 'java',
    tools: [['javac']], version: ['-version'], ok: /javac \d/,
    install: 'https://adoptium.net/',
    rules: [
      'Java project without Maven or Gradle (unless the user asks for one): every .java file in src/ without a package line, the start in src/Main.java with public static void main(String[] args).',
      'Standard library only. A window: Swing. Glazecode compiles everything in src/ into out/ and runs Main.',
    ],
    check: ({ files }) => ['javac', '-encoding', 'UTF-8', '-d', 'out', ...files.filter((f) => f.endsWith('.java'))],
    prepare: ({ files }) => [['javac', '-encoding', 'UTF-8', '-d', 'out', ...files.filter((f) => f.endsWith('.java'))]],
    run({ root, files }) {
      const main = files.find((f) => f.endsWith('.java') && /static\s+void\s+main\s*\(/.test(read(root, f)));
      return main ? ['java', '-cp', 'out', path.posix.basename(main, '.java')] : null;
    },
    parse: (out, root) => lineErrors(out, root, /^(.+?\.java):(\d+): (error: .+)$/gm),
  },
  {
    id: 'cpp', name: 'C++', ext: ['cpp', 'cc', 'cxx', 'hpp', 'hh'], markers: [],
    ask: /(?:^|[^\w])c\+\+|\bcpp\b/i,
    tools: [['g++'], ['clang++']], version: ['--version'], ok: /\d+\.\d+/,
    install: WIN ? 'https://www.msys2.org/' : process.platform === 'darwin' ? 'https://developer.apple.com/xcode/resources/' : 'https://gcc.gnu.org/',
    rules: [
      'C++ project: main.cpp plus more .cpp/.hpp files in the same folder, C++17 and the standard library only. Glazecode builds every .cpp file together into one program.',
      'After printing a prompt without a newline, call std::cout.flush() so it shows before input is read.',
    ],
    check: ({ tool, files }) => [...tool, '-std=c++17', '-fsyntax-only', ...files.filter((f) => /\.(cpp|cc|cxx)$/.test(f))],
    prepare: ({ root, tool, files }) => [{ mkdir: 'build' }, [...tool, '-std=c++17', '-o', exe(root), ...files.filter((f) => /\.(cpp|cc|cxx)$/.test(f))]],
    run: ({ root }) => [exe(root)],
    parse: (out, root) => lineErrors(out, root, /^(.+?\.(?:cpp|cc|cxx|hpp|hh|h)):(\d+):(\d+): ((?:fatal )?error: .+)$/gm),
  },
  {
    id: 'c', name: 'C', ext: ['c', 'h'], markers: [],
    ask: /\b(?:ansi c|c99|c11|c17)\b/i, word: 'c',
    tools: [['gcc'], ['clang']], version: ['--version'], ok: /\d+\.\d+/,
    install: WIN ? 'https://www.msys2.org/' : process.platform === 'darwin' ? 'https://developer.apple.com/xcode/resources/' : 'https://gcc.gnu.org/',
    rules: [
      'C project: main.c plus more .c/.h files in the same folder, C11 and the standard library only. Glazecode builds every .c file together into one program.',
      'After printf of a prompt without a newline, call fflush(stdout) so it shows before input is read.',
    ],
    check: ({ tool, files }) => [...tool, '-std=c11', '-fsyntax-only', ...files.filter((f) => f.endsWith('.c'))],
    prepare: ({ root, tool, files }) => [{ mkdir: 'build' }, [...tool, '-std=c11', '-o', exe(root), ...files.filter((f) => f.endsWith('.c'))]],
    run: ({ root }) => [exe(root)],
    parse: (out, root) => lineErrors(out, root, /^(.+?\.[ch]):(\d+):(\d+): ((?:fatal )?error: .+)$/gm),
  },
  {
    id: 'php', name: 'PHP', ext: ['php'], markers: ['composer.json'],
    ask: /\bphp\b|\blaravel\b|\bsymfony\b/i,
    tools: [['php']], version: ['-v'], ok: /^PHP \d/,
    install: 'https://www.php.net/downloads',
    rules: [
      'PHP project without frameworks or Composer packages unless asked. A web page is index.php, served by PHP\'s built-in server (Glazecode starts it at http://127.0.0.1:8000); a command-line script is main.php.',
    ],
    checkEach: (f, tool) => (f.endsWith('.php') ? [...tool, '-l', f] : null),
    run: ({ tool, files }) => (files.includes('index.php') ? [...tool, '-S', '127.0.0.1:8000'] : files.includes('main.php') ? [...tool, 'main.php'] : null),
    parse: (out, root) => [...out.matchAll(/(?:Parse|Fatal) error:\s*(.+?) in (.+?\.php) on line (\d+)/g)].map((m) => `${rel(root, m[2])}:${m[3]} ${m[1]}`),
  },
  {
    id: 'ruby', name: 'Ruby', ext: ['rb'], markers: ['Gemfile'],
    ask: /\bruby on rails\b|\brails app\b/i, word: 'ruby',
    tools: [['ruby']], version: ['-v'], ok: /^ruby \d/,
    install: 'https://www.ruby-lang.org/en/downloads/',
    rules: ['Ruby project: the program starts in main.rb, standard library only unless the user asks for a gem.'],
    checkEach: (f, tool) => (f.endsWith('.rb') ? [...tool, '-c', f] : null),
    run: ({ tool, files }) => (files.includes('main.rb') ? [...tool, 'main.rb'] : null),
    parse: (out, root) => lineErrors(out, root, /^(.+?\.rb):(\d+): (.+)$/gm).filter((e) => !/Syntax OK/.test(e)),
  },
  {
    id: 'kotlin', name: 'Kotlin', ext: ['kt', 'kts'], markers: [],
    ask: /\bkotlin\b/i,
    tools: [['kotlinc']], version: ['-version'], ok: /kotlinc/,
    install: 'https://kotlinlang.org/docs/command-line.html',
    rules: ['Kotlin project without Gradle unless asked: main.kt with fun main(), more .kt files next to it, standard library only.'],
    prepare: ({ tool, files }) => [{ mkdir: 'build' }, [...tool, ...files.filter((f) => f.endsWith('.kt')), '-include-runtime', '-d', 'build/app.jar']],
    run: () => ['java', '-jar', 'build/app.jar'],
    parse: (out, root) => lineErrors(out, root, /^(.+?\.kt):(\d+):(\d+): (error: .+)$/gm),
  },
  {
    id: 'swift', name: 'Swift', ext: ['swift'], markers: ['Package.swift'],
    ask: /\bswiftui\b|\bswift (?:app|program|script|code|package)\b|\b(?:in|with|using) swift\b/i,
    tools: [['swift']], version: ['--version'], ok: /Swift version/i,
    install: 'https://www.swift.org/install/',
    rules: ['Swift project: a command-line program is main.swift (top-level code). An iPhone or Mac app needs Xcode: write the SwiftUI files and say that it opens in Xcode.'],
    run: ({ files }) => (files.includes('main.swift') ? ['swift', 'main.swift'] : null),
    parse: (out, root) => lineErrors(out, root, /^(.+?\.swift):(\d+):(\d+): (error: .+)$/gm),
  },
  {
    id: 'dart', name: 'Dart', ext: ['dart'], markers: ['pubspec.yaml'],
    ask: /\bdart\b(?!s\b|\s*board)|\bflutter\b/i,
    tools: [['dart']], version: ['--version'], ok: /Dart SDK/i,
    install: 'https://dart.dev/get-dart',
    rules: ['Dart project: pubspec.yaml and bin/main.dart with void main(). A Flutter app needs the Flutter SDK: write lib/main.dart and pubspec.yaml and say that it runs with flutter run.'],
    check: () => ['dart', 'analyze', '--fatal-infos=false'],
    run: ({ files }) => (files.includes('bin/main.dart') ? ['dart', 'run', 'bin/main.dart'] : files.includes('main.dart') ? ['dart', 'run', 'main.dart'] : null),
    parse: (out, root) => [...out.matchAll(/error - (.+?\.dart):(\d+):(\d+) - (.+)/g)].map((m) => `${rel(root, m[1])}:${m[2]}:${m[3]} ${m[4]}`),
  },
  {
    id: 'shell', name: 'Bash', ext: ['sh', 'bash'], markers: [],
    ask: /\b(?:bash|shell|zsh) script\b|\bin bash\b/i,
    tools: [['bash']], version: ['--version'], ok: /bash/i,
    install: WIN ? 'https://git-scm.com/download/win' : 'https://www.gnu.org/software/bash/',
    rules: ['Bash script: one .sh file starting with #!/usr/bin/env bash and set -euo pipefail. Work only inside the folder it is started in unless the user names another, and ask before deleting anything.'],
    checkEach: (f, tool) => (/\.(sh|bash)$/.test(f) ? [...tool, '-n', f] : null),
    run: ({ tool, files }) => { const f = files.find((x) => /\.(sh|bash)$/.test(x)); return f ? [...tool, f] : null; },
    parse: (out, root) => lineErrors(out, root, /^(.+?\.(?:sh|bash)): line (\d+): (.+)$/gm),
  },
  {
    id: 'powershell', name: 'PowerShell', ext: ['ps1'], markers: [],
    ask: /\bpowershell\b|\.ps1\b/i,
    tools: WIN ? [['powershell', '-NoProfile']] : [['pwsh', '-NoProfile']], version: ['-Command', '$PSVersionTable.PSVersion.Major'], ok: /^\d+/,
    install: 'https://learn.microsoft.com/powershell/scripting/install/installing-powershell',
    rules: ['PowerShell script: one .ps1 file with approved verbs and $ErrorActionPreference = "Stop". Work only inside the folder it is started in unless the user names another, and ask before deleting anything (use -WhatIf or a confirmation).'],
    run: ({ tool, files }) => { const f = files.find((x) => x.endsWith('.ps1')); return f ? [...tool, '-ExecutionPolicy', 'Bypass', '-File', f] : null; },
    parse: () => [],
  },
];
for (const l of LANGS) if (l.word) l.near = near(l.word);

/** A project in a language Glazecode has no entry for: the model follows what is already there. */
const OTHER = {
  id: 'other', name: 'the project\'s language', ext: ['js', 'cjs', 'mjs'], markers: [],
  // only for plain scripts among the changed files: anything with imports or JSX may go through a build step first
  tools: [['node']], version: ['-v'], ok: /^v\d+/,
  checkEach: (f, tool, root) => (/\.[cm]?js$/.test(f) && !/^\s*(?:import|export)\b|<\/?[A-Za-z][\w.]*[^<>]*>\s*[);]?\s*$/m.test(read(root, f)) ? [...tool, '--check', f] : null),
  parse: (out, root) => byId('node').parse(out, root),
  rules: ['Existing project: keep its language, folder layout, build files, naming and code style. Change only what the request needs, and read the files that are listed but not shown before changing code that depends on them.'],
};

const BY_ID = new Map([...LANGS, OTHER].map((l) => [l.id, l]));
const byId = (id) => BY_ID.get(id) || null;

/** The language a request names ("a todo app in rust", "python script that renames photos"), or null. */
function fromText(text) {
  const t = String(text || '');
  let best = null;
  for (const l of LANGS) {
    const m = t.match(l.ask) || (l.near && t.match(l.near));
    if (m && (!best || m.index < best.at)) best = { lang: l, at: m.index };
  }
  return best ? best.lang : null;
}

// work that is a program, not a page: without a named language it goes to Python (or Node when Python is missing)
const PROGRAM = /\b(?:script|skript|cli|command[- ]line|terminal app|console app|bot|scraper|crawler|automat\w*|rename (?:my |the )?files|batch|csv|excel|spreadsheet|pdf|backend|rest api|api server|web server|server for|discord|telegram|cron|parser|software|desktop|pen[- ]?test\w*)\b/i;
const program = (text) => PROGRAM.test(String(text || ''));

/** The language a project's files are in, or null for a website or an empty folder. */
function fromFiles(list) {
  const names = (list || []).map((f) => String(f).replace(/\\/g, '/'));
  const base = names.map((f) => path.posix.basename(f));
  for (const l of LANGS) if (l.markers.some((m) => (m instanceof RegExp ? base.some((b) => m.test(b)) : base.includes(m)))) return l;
  const pkg = base.includes('package.json');
  const web = names.some((f) => /\.(html?|jsx|tsx|vue|svelte|css)$/i.test(f));
  const count = new Map();
  for (const f of names) {
    const ext = path.posix.extname(f).slice(1).toLowerCase();
    const l = LANGS.find((x) => x.ext.includes(ext) && x.id !== 'node');
    if (l) count.set(l, (count.get(l) || 0) + 1);
  }
  const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  // a bigger JavaScript project that is no website itself, even with a few pages or build scripts in it: an extension, a tool, a monorepo
  const js = names.filter((f) => /\.(m|c)?js$|\.ts$/i.test(f)).length;
  const site = names.some((f) => /^(?:(?:public|src|app|www)\/)?index\.html?$|\.(jsx|tsx|vue|svelte|astro)$|(^|\/)(vite|next|nuxt|astro|svelte|webpack)\.config\./i.test(f));
  if (pkg && js >= 8 && !site && (!top || js > top[1])) return web ? OTHER : byId('node');
  if (top && !(web && top[1] < 2)) return top[0];
  // a node program: JavaScript and a package.json, but nothing for a browser
  if (pkg && !web && names.some((f) => /\.(m|c)?js$|\.ts$/.test(f))) return byId('node');
  // code, but in nothing above and no web pages: keep to what the project does
  if (!web && names.filter((f) => isCode(f) && !/\.(md|txt|json|ya?ml|toml|ini|cfg|xml|csv|svg)$/i.test(f)).length >= 2) return OTHER;
  return null;
}

const found = new Map(); // id -> tool command list, or null when not installed
/** The command that runs this language's tool on this PC (e.g. ['py', '-3']), or null. Cached; re-checked while missing. */
function tool(lang) {
  if (!lang) return null;
  if (found.get(lang.id)) return found.get(lang.id);
  let hit = null;
  for (const t of lang.tools) {
    try {
      const r = cp.spawnSync(t[0], [...t.slice(1), ...lang.version], { encoding: 'utf8', timeout: 15000, windowsHide: true, shell: WIN && t[0] === 'npm' });
      if (r.status === 0 && lang.ok.test(`${r.stdout || ''}${r.stderr || ''}`.trim())) { hit = t; break; }
    } catch { /* not there */ }
  }
  found.set(lang.id, hit);
  return hit;
}

/** What the model is told about this language, and whether Glazecode can check and run it here. */
function rules(lang, has = !!tool(lang)) {
  if (!lang) return '';
  return [
    ...lang.rules,
    lang.id === 'other' || !lang.tools.length || (lang.engine && !lang.run) ? '' : has
      ? `${lang.name} is installed on this PC: Glazecode checks every change with the compiler and the user starts the program with the Run button. Never tell the user to install or run anything.`
      : `${lang.name} is not installed on this PC, so the code can't be checked or run here yet. Write it anyway, complete and correct.`,
    lang.engine || lang.id === 'other' ? '' : 'Write a short README.md for anything bigger than one file: what it does and how to use it.',
  ].filter(Boolean).join('\n');
}

/** How a new program gets tests without installing anything; proof.js runs them. */
const TESTS = {
  python: 'with unittest, in test_main.py',
  node: 'with node:test, in test.js, and "test": "node --test" in package.json',
  go: 'in main_test.go',
  rust: 'in a #[cfg(test)] module',
};
/** What the planner is told: the language, the kind of program, and what step 1 sets up. */
function planNote(lang) {
  const first = lang.rules[0].split(/(?<=\.) /)[0];
  return `The project is written in ${lang.name}. Step 1 sets up the skeleton: ${first} Build exactly the kind of program the request asks for (a command-line app stays a command-line app, no web server or window unless asked). Use 2 to 4 steps: each step adds a whole feature, not one function.${TESTS[lang.id] ? ` The last step also writes a few automatic tests for the important parts (${TESTS[lang.id]}), without needing input or a window.` : ''}`;
}

/** Compiler output as "file:line message" errors. */
function lineErrors(out, root, re) {
  const errs = [];
  for (const m of String(out).matchAll(re)) {
    const msg = m[m.length - 1].trim();
    const col = m.length > 4 && m[3] ? `:${m[3]}` : '';
    errs.push(`${rel(root, m[1])}:${m[2]}${col} ${msg}`);
  }
  return [...new Set(errs)];
}

/**
 * What went wrong when the program itself stopped with an error: the place in the project's own code
 * (Python names it last, most other languages first) and the message, then the last lines it printed.
 */
function crash(out, root, lang) {
  const text = String(out || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const spots = [];
  const re = /File "(.+?)", line (\d+)|([\w./\\:-]+\.(?:py|js|mjs|cjs|ts|go|rs|cs|java|kt|c|cpp|cc|php|rb|swift|dart|sh)):(?:line )?(\d+)|\((\w+\.(?:java|kt)):(\d+)\)|in (.+?\.cs):line (\d+)/g;
  for (const m of text.matchAll(re)) {
    const file = m[1] || m[3] || m[5] || m[7];
    const line = m[2] || m[4] || m[6] || m[8];
    const r = rel(root, file.replace(/^file:\/\/\/?/, ''));
    if (/(^|\/)(\.venv|venv|node_modules|site-packages|\.cargo|go\/src)\//.test(r) || r.startsWith('..') || /^[a-z]:/i.test(r)) continue;
    const local = fs.existsSync(path.join(root, r)) ? r : (findFile(root, path.posix.basename(r)) || '');
    if (local) spots.push(`${local}:${line}`);
  }
  const at = lang && lang.id === 'python' ? spots[spots.length - 1] : spots[0];
  const msg = (lang && lang.id === 'python' ? [...lines].reverse() : lines).find((l) => /\b(?:\w*Error|Exception|panic(?:ked)?|Unhandled exception|fatal error)\b/i.test(l)) || lines[lines.length - 1] || '';
  return `${at ? `${at} ` : ''}${msg.trim()}\nThe last lines it printed:\n${lines.slice(-15).join('\n')}`;
}

function findFile(root, name) {
  const hits = [];
  const walk = (dir, depth) => {
    let list = [];
    try { list = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.name.startsWith('.') || ['node_modules', 'target', 'bin', 'obj', 'out', 'build', 'venv'].includes(e.name)) continue;
      const r = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory() && depth < 4) walk(r, depth + 1); else if (e.name === name) hits.push(r);
    }
  };
  walk('', 0);
  return hits.length === 1 ? hits[0] : null;
}

function read(root, rel) { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return ''; } }
function readJson(root, rel) { try { return JSON.parse(read(root, rel)); } catch { return null; } }
function rel(root, file) {
  const f = String(file).replace(/^\.[\\/]+/, '');
  const r = path.isAbsolute(f) ? path.relative(root, f) : f;
  return r.replace(/\\/g, '/');
}
const venvPython = (root) => path.join(root, '.venv', WIN ? 'Scripts' : 'bin', WIN ? 'python.exe' : 'python');
const exe = (root) => path.join(root, 'build', WIN ? 'app.exe' : 'app');

/** Run a command without a window and collect what it prints. Never throws; a command that hangs is stopped. */
function capture(cmd, root, { env = {}, timeout = 180000 } = {}) {
  return new Promise((resolve) => {
    let output = '';
    let done = false;
    const finish = (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, output }); } };
    let p;
    try {
      p = cp.spawn(cmd[0], cmd.slice(1), { cwd: root, shell: WIN && /^(npm|npx)$/.test(cmd[0]), windowsHide: true, env: { ...process.env, ...env } });
    } catch (e) { return resolve({ code: 127, output: e.message }); }
    const timer = setTimeout(() => { stopProcess(p); finish('timeout'); }, timeout);
    const add = (d) => { output += d.toString(); if (output.length > 200000) output = output.slice(-100000); };
    p.stdout.on('data', add);
    p.stderr.on('data', add);
    p.on('error', (e) => { output += e.message; finish(127); });
    p.on('close', (code) => finish(code === null ? 1 : code));
  });
}

function stopProcess(p) {
  if (!p || p.exitCode !== null) return;
  if (WIN) cp.spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true });
  else p.kill('SIGTERM');
}

const BUILT = /(^|\/)(\.?venv|node_modules|target|out|build|bin|obj|__pycache__)\//;
/** The project's own source files, without what compilers and package managers put there. */
const sources = (list) => (list || []).map((f) => String(f).replace(/\\/g, '/')).filter((f) => !BUILT.test(f));
const show = (cmd) => cmd.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
const tailLines = (s, n) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/).filter((l) => l.trim()).slice(-n).join('\n');

/**
 * Compile the project the way its language does, without running it. Errors as "file:line message";
 * [] when it compiles, null when this PC can't check it (compiler missing, or nothing to check yet).
 */
async function checkProject(root, lang, list) {
  const t = tool(lang);
  if (!t || (!lang.check && !lang.checkEach)) return null;
  const files = sources(list);
  if (!files.some((f) => lang.ext.includes(path.posix.extname(f).slice(1).toLowerCase()))) return null;
  const ctx = { root, tool: t, files };
  if (lang.id === 'go') {
    for (const s of lang.prepare(ctx)) {
      const r = await capture(s, root);
      if (r.code) return [`${show(s)} failed:\n${tailLines(r.output, 8)}`];
    }
  }
  let out = '';
  let failed = false;
  let last = null;
  if (lang.check) {
    last = lang.check(ctx);
    if (!last) return null;
    const r = await capture(last, root, { env: lang.env });
    if (r.code === 'timeout') return [];
    out = r.output;
    failed = r.code !== 0;
  } else {
    for (const f of files.slice(0, 60)) {
      const c = lang.checkEach(f, t, root);
      if (!c) continue;
      const r = await capture(c, root, { env: lang.env, timeout: 30000 });
      if (r.code && r.code !== 'timeout') { out += `${r.output}\n`; failed = true; last = c; }
    }
  }
  if (!failed) return [];
  const errs = lang.parse(out, root);
  return errs.length ? errs.slice(0, 10) : [`${show(last)} failed:\n${tailLines(out, 20)}`];
}

// Python: the top-level imports of every file that are neither the standard library nor the project's own files.
// Uses Python's own parser, so it is exact. Names whose package is called differently are mapped.
const PY_IMPORTS = [
  'import ast, json, sys, os',
  'out = {}',
  'local = set()',
  'for f in sys.argv[1:]:',
  '    local.add(os.path.splitext(os.path.basename(f))[0]); local.add(f.replace("\\\\", "/").split("/")[0])',
  'for f in sys.argv[1:]:',
  '    try: tree = ast.parse(open(f, encoding="utf-8").read())',
  '    except Exception: continue',
  '    for n in ast.walk(tree):',
  '        names = [a.name for a in n.names] if isinstance(n, ast.Import) else [n.module] if isinstance(n, ast.ImportFrom) and n.module and not n.level else []',
  '        for m in names:',
  '            top = m.split(".")[0]',
  '            if top not in sys.stdlib_module_names and top not in local: out.setdefault(top, f)',
  'print(json.dumps(out))',
].join('\n');
const PYPI = { bs4: 'beautifulsoup4', PIL: 'pillow', yaml: 'pyyaml', cv2: 'opencv-python', sklearn: 'scikit-learn', dotenv: 'python-dotenv', telegram: 'python-telegram-bot', discord: 'discord.py', dateutil: 'python-dateutil', jwt: 'pyjwt', serial: 'pyserial', win32api: 'pywin32', win32con: 'pywin32', Crypto: 'pycryptodome', docx: 'python-docx', pptx: 'python-pptx', fitz: 'pymupdf', attr: 'attrs', google: 'google-api-python-client', OpenGL: 'PyOpenGL', usb: 'pyusb', magic: 'python-magic', slugify: 'python-slugify', multipart: 'python-multipart' };

/**
 * Mistakes with exactly one right fix, made here instead of by the model: a Python package that is imported but
 * missing from requirements.txt is added. Returns [{ rel, kind, what }] like the React fixes.
 */
async function fixProject(root, lang, list) {
  if (lang && lang.id === 'node') return fixNode(root, list);
  if (lang && lang.id === 'rust') return fixRust(root, list);
  if (!lang || lang.id !== 'python') return [];
  const t = tool(lang);
  const files = sources(list).filter((f) => /\.pyw?$/.test(f));
  if (!t || !files.length) return [];
  const r = await capture([...t, '-c', PY_IMPORTS, ...files], root, { timeout: 30000 });
  let found = {};
  try { found = JSON.parse(r.output.trim().split(/\r?\n/).pop()); } catch { return []; }
  const have = read(root, 'requirements.txt');
  const listed = new Set(have.split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim().split(/[=<>!~;[\s]/)[0].toLowerCase()).filter(Boolean));
  const add = [...new Set(Object.keys(found).map((m) => PYPI[m] || m))].filter((p) => !listed.has(p.toLowerCase()) && !listed.has(p.toLowerCase().replace(/-/g, '_')));
  if (!add.length) return [];
  fs.writeFileSync(path.join(root, 'requirements.txt'), `${have.replace(/\s*$/, have.trim() ? '\n' : '')}${add.join('\n')}\n`);
  return [{ rel: 'requirements.txt', kind: 'python-requirements', what: `added ${add.join(', ')} (imported in ${[...new Set(Object.values(found))].join(', ')})` }];
}

/** Node: packages that are require()d or imported but missing from package.json go in with "latest". */
function fixNode(root, list) {
  const pkgText = read(root, 'package.json');
  if (!pkgText) return [];
  let pkg;
  try { pkg = JSON.parse(pkgText); } catch { return []; }
  const have = new Set([...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {})]);
  const builtin = new Set(require('module').builtinModules);
  const found = {};
  for (const f of sources(list).filter((x) => /\.(c|m)?[jt]sx?$/.test(x))) {
    for (const m of read(root, f).matchAll(/(?:require\(\s*|import\s*\(\s*|from\s+|^\s*import\s+)['"]([^'"./][^'"]*)['"]/gm)) {
      const spec = m[1];
      if (spec.startsWith('node:') || /^(https?|data):/.test(spec)) continue;
      const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      if (!builtin.has(name) && !have.has(name) && !found[name]) found[name] = f;
    }
  }
  const add = Object.keys(found);
  if (!add.length) return [];
  pkg.dependencies = { ...(pkg.dependencies || {}) };
  for (const n of add) pkg.dependencies[n] = 'latest';
  fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  return [{ rel: 'package.json', kind: 'node-dependencies', what: `added ${add.join(', ')} (imported in ${[...new Set(Object.values(found))].join(', ')})` }];
}

/** Rust: crates used in the code but missing from Cargo.toml's [dependencies]. */
function fixRust(root, list) {
  const toml = read(root, 'Cargo.toml');
  if (!toml) return [];
  const files = sources(list).filter((x) => /\.rs$/.test(x));
  const local = new Set(['std', 'core', 'alloc', 'crate', 'self', 'super', 'proc_macro', 'test']);
  for (const f of files) local.add(path.basename(f, '.rs'));
  for (const f of files) for (const m of read(root, f).matchAll(/^\s*(?:pub\s+)?mod\s+(\w+)/gm)) local.add(m[1]);
  const pkgName = (toml.match(/^\s*name\s*=\s*"([^"]+)"/m) || [])[1];
  if (pkgName) local.add(pkgName.replace(/-/g, '_'));
  const deps = (toml.match(/\[dependencies\]([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/m) || ['', ''])[1];
  const have = new Set([...deps.matchAll(/^\s*([\w-]+)\s*=/gm)].map((m) => m[1].replace(/-/g, '_')));
  const found = {};
  for (const f of files) {
    for (const m of read(root, f).matchAll(/^\s*(?:pub\s+)?(?:use\s+:{0,2}|extern\s+crate\s+)(\w+)/gm)) {
      const c = m[1];
      if (!local.has(c) && !have.has(c) && !found[c]) found[c] = f;
    }
  }
  const add = Object.keys(found);
  if (!add.length) return [];
  const lines = add.map((c) => `${c} = "*"`).join('\n');
  const next = /^\s*\[dependencies\]\s*$/m.test(toml) ? toml.replace(/^(\s*\[dependencies\]\s*)$/m, (x) => `${x}\n${lines}`) : `${toml.replace(/\s*$/, '')}\n\n[dependencies]\n${lines}\n`;
  fs.writeFileSync(path.join(root, 'Cargo.toml'), next);
  return [{ rel: 'Cargo.toml', kind: 'rust-dependencies', what: `added ${add.join(', ')} (used in ${[...new Set(Object.values(found))].join(', ')})` }];
}

/**
 * The usage line a command-line program printed when it was started without the arguments it needs, or ''.
 * Only when nothing in the output looks like a crash.
 */
function usage(out) {
  const text = String(out || '');
  if (/Traceback \(most recent|panicked at|Unhandled exception|Exception in thread|^\s+at \S+ \(|segmentation fault|error\[E\d+\]|\bSyntaxError\b/im.test(text)) return '';
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 40) return '';
  const u = lines.find((l) => /^(usage|use|syntax|použitie|verwendung|uso)\s*:/i.test(l) || /^usage\s+\S/i.test(l)) || (lines.some((l) => /missing (required )?(argument|command|subcommand)|expected (an? )?(argument|command)|no command (given|provided)|requires? (an? )?(argument|command)/i.test(l)) ? lines.find((l) => /argument|command/i.test(l)) : '');
  return u ? u.slice(0, 160) : '';
}

/**
 * The environment the AI's commands run in. A Python project's own .venv comes first on PATH (it's made first if
 * there is none), so pip install and pytest stay inside the project instead of changing the system's Python.
 */
async function commandEnv(root, lang, say = () => {}) {
  const env = { ...((lang && lang.env) || {}) };
  if (!lang || lang.id !== 'python' || !root) return env;
  const py = venvPython(root);
  const t = tool(lang);
  if (!fs.existsSync(py) && t) {
    say('Making the project\'s .venv…\n');
    await capture([...t, '-m', 'venv', '.venv'], root, { timeout: 120000 });
  }
  // what requirements.txt lists is installed first, the same way the Run button does it
  if (t && lang.prepare) {
    for (const step of lang.prepare({ root, tool: t })) {
      if (typeof step.done === 'function') { step.done(); continue; }
      if (step.includes('venv')) continue;
      say('Installing requirements.txt into .venv…\n');
      const r = await capture(step, root, { env: lang.env, timeout: 600000 });
      if (r.code) { say(`${tailLines(r.output || '', 12)}\n`); break; }
    }
  }
  if (fs.existsSync(py)) {
    const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    env[key] = `${path.dirname(py)}${path.delimiter}${process.env[key] || ''}`;
    env.VIRTUAL_ENV = path.join(root, '.venv');
  }
  return env;
}

module.exports = { commandEnv, usage, fixProject, capture, checkProject, sources, show, tailLines, stopProcess, LANGS, CODE_EXT, isCode, byId, fromText, fromFiles, program, tool, rules, planNote, lineErrors, crash, venvPython };
