// Past chats, kept on this PC only (VS Code's extension storage), so you can reopen an earlier conversation.
'use strict';

const KEY = 'glazecode.chats';
const MAX_CHATS = 40;
const MAX_MESSAGES = 60;
const MAX_BYTES = 8e6;

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** A short title from the first thing the user asked. */
function titleOf(messages) {
  const first = (messages || []).find((m) => m.role === 'user' && m.kind !== 'repair');
  if (!first) return 'Empty chat';
  const t = String(first.display ?? first.content ?? '').replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 70 ? t.slice(0, 67) + '…' : t || 'Untitled chat';
}

function list(state) {
  const all = state.get(KEY);
  return Array.isArray(all) ? all.slice().sort((a, b) => b.updated - a.updated) : [];
}

function get(state, id) {
  return list(state).find((c) => c.id === id);
}

/** Insert or update a chat. Chats without a question from the user are not kept. */
async function put(state, { id, messages, projectRoot, plan }) {
  let all = list(state).filter((c) => c.id !== id);
  if ((messages || []).some((m) => m.role === 'user')) {
    all.unshift({ id, title: titleOf(messages), updated: Date.now(), projectRoot: projectRoot || null, plan: plan || null, messages: messages.slice(-MAX_MESSAGES) });
  }
  all = all.slice(0, MAX_CHATS);
  while (all.length > 1 && JSON.stringify(all).length > MAX_BYTES) all.pop();
  await state.update(KEY, all);
}

async function remove(state, id) {
  await state.update(KEY, list(state).filter((c) => c.id !== id));
}

function ago(ms, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

module.exports = { KEY, newId, titleOf, list, get, put, remove, ago };
