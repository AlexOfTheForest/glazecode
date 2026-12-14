// What other extensions can do with Glazecode. They get it with
//   const glaze = await vscode.extensions.getExtension('glazecode.glazecode-ai').activate();
// and list "glazecode.glazecode-ai" under extensionDependencies.
const vscode = require('vscode');

const agents = new Map(); // name -> { name, instructions, mode, model, server, from }
const commands = new Map(); // name -> { name, description, run, from }
const changed = new vscode.EventEmitter();
const BUILT_IN = ['compact', 'clear', 'new', 'ask', 'agent', 'team', 'model'];

function check(cond, msg) { if (!cond) throw new Error(`Glazecode: ${msg}`); }

function create(hooks) {
  return Object.freeze({
    version: 1,

    /** Adds an agent to the chat's mode menu. Returns a Disposable that removes it. */
    registerAgent(def) {
      check(def && typeof def.name === 'string' && def.name.trim(), 'registerAgent needs a name');
      const a = {
        name: def.name.trim().slice(0, 40),
        instructions: String(def.instructions || '').slice(0, 8000),
        mode: def.mode === 'ask' ? 'ask' : 'agent',
        model: typeof def.model === 'string' ? def.model : '',
        server: typeof def.server === 'string' ? def.server : '',
        from: String(def.from || 'an extension').slice(0, 60),
      };
      agents.set(a.name, a);
      changed.fire();
      return new vscode.Disposable(() => { if (agents.get(a.name) === a) { agents.delete(a.name); changed.fire(); } });
    },

    /**
     * Adds a /command to the chat. `run(args, info)` may return text: it is then sent to the
     * chat as if the user typed it. info = { projectFolder, model }.
     */
    registerCommand(def) {
      check(def && /^[a-z][a-z0-9-]{1,30}$/.test(def.name || ''), 'command names are 2-31 lowercase letters, digits or dashes');
      check(!BUILT_IN.includes(def.name), `/${def.name} is built in`);
      check(typeof def.run === 'function', 'registerCommand needs a run function');
      const c = { name: def.name, description: String(def.description || '').slice(0, 120), arg: String(def.argument || '').slice(0, 40), run: def.run };
      commands.set(c.name, c);
      changed.fire();
      return new vscode.Disposable(() => { if (commands.get(c.name) === c) { commands.delete(c.name); changed.fire(); } });
    },

    /** Puts text in the chat box (not sent). */
    prefill(text) { return hooks.prefill(String(text || '').slice(0, 20000)); },

    /** Sends text to the chat, as if the user typed it. */
    send(text) { return hooks.send(String(text || '').slice(0, 20000)); },

    /** The project folder the chat works in, or null. */
    projectFolder() { return hooks.root(); },
  });
}

module.exports = {
  create,
  agents: () => [...agents.values()],
  commands: () => [...commands.values()],
  command: (name) => commands.get(name),
  onDidChange: changed.event,
};
