// Ghost-text autocomplete using the user's own model.
const vscode = require('vscode');
const path = require('path');
const providers = require('./providers');
const openrouter = require('./openrouter');

const SKIP_SCHEMES = new Set(['output', 'glazecode-proposal', 'vscode-scm', 'debug']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SYSTEM = [
  'You are a code completion engine. The user shows a file with a <CURSOR> marker.',
  'Reply with ONLY the text to insert at <CURSOR>: no explanations, no markdown fences,',
  'never repeat code that is already before or after the cursor. Prefer short completions (one line to one small block).',
].join(' ');

class AutocompleteProvider {
  constructor() { this.fimUnsupported = new Set(); }

  async provideInlineCompletionItems(doc, position, _context, token) {
    const cfg = vscode.workspace.getConfiguration('glazecode');
    if (!cfg.get('autocomplete.enabled', true) || SKIP_SCHEMES.has(doc.uri.scheme)) return;
    const c = providers.config();
    const model = c.autocompleteModel;
    if (!c.baseUrl || !model) return;
    // On a ChatGPT or Copilot plan every request counts against the plan; suggestions while typing would use it up fast.
    if (c.apiType === 'chatgpt' || c.apiType === 'copilot') return;
    // The same for OpenRouter's free models: there are only so many requests a day.
    if (openrouter.isAuto(c.baseUrl, c.chatModel)) return;

    await sleep(cfg.get('autocomplete.debounceMs', 350));
    if (token.isCancellationRequested) return;

    const offset = doc.offsetAt(position);
    const text = doc.getText();
    const prefix = text.slice(Math.max(0, offset - 4000), offset);
    const suffix = text.slice(offset, offset + 1500);
    if (!prefix.trim()) return;
    // Don't complete in the middle of a word.
    const lineAfter = doc.lineAt(position.line).text.slice(position.character);
    if (/^\w/.test(lineAfter)) return;

    const ctl = new AbortController();
    const sub = token.onCancellationRequested(() => ctl.abort());
    let out = '';
    try {
      const useFim = cfg.get('autocomplete.mode', 'fim') === 'fim' && c.apiType === 'openai' && !this.fimUnsupported.has(model);
      if (useFim) {
        try {
          out = await providers.completeFim({ prompt: prefix, suffix, model, signal: ctl.signal, maxTokens: 128 });
        } catch (e) {
          if (ctl.signal.aborted) return;
          if (!(e.status >= 400 && e.status < 500)) return;
          this.fimUnsupported.add(model); // e.g. model has no FIM template: use chat from now on
          out = await this.viaChat(doc, prefix, suffix, model, ctl.signal);
        }
      } else {
        out = await this.viaChat(doc, prefix, suffix, model, ctl.signal);
      }
    } catch {
      return; // errors are visible in the traffic log
    } finally {
      sub.dispose();
    }
    if (token.isCancellationRequested) return;
    out = providers.cleanCode(out).replace(/\s+$/, '');
    if (!out.trim()) return;
    return [new vscode.InlineCompletionItem(out, new vscode.Range(position, position))];
  }

  viaChat(doc, prefix, suffix, model, signal) {
    return providers.chat({
      system: SYSTEM,
      messages: [{ role: 'user', content: `File: ${path.basename(doc.fileName)} (${doc.languageId})\n\n${prefix}<CURSOR>${suffix}` }],
      model, signal, purpose: 'autocomplete', maxTokens: 128, temperature: 0,
    });
  }
}

module.exports = { AutocompleteProvider };
