// The AI panel's state: server settings (localStorage; the key is in the OS password store) and the saved
// conversations of each connection (ai-chats.ts). Only names, types, indexes, your question, the
// current query and (for Fix) its error are sent. Never rows.
import { mentionedFirst, parts, systemPrompt, type Table } from './ai';
import { clearChats, loadChats, newest, storeChats, title, type Chat, type Step } from './ai-chats';
import { api, errMsg } from './api';
import { ws } from './workspace.svelte';

export type Action = 'explain' | 'optimize' | 'fix';

const ASK: Record<Action, string> = {
  explain: 'Explain what this query does.',
  optimize: 'How can this query be made faster? Include indexes worth adding.',
  fix: 'This query failed. Say what is wrong and give the corrected query.',
};

const DEFAULT_URL = 'http://localhost:11434/v1';
// Addresses a key was saved for, so Reset all can find each one.
const keyUrls = (): string[] => JSON.parse(localStorage.getItem('querydb.ai.keys') ?? '[]');

export const ai = $state({
  open: false,
  full: false, // the panel covers the sidebar and tabs
  url: localStorage.getItem('querydb.ai.url') ?? DEFAULT_URL,
  model: localStorage.getItem('querydb.ai.model') ?? '',
  lists: {} as Record<string, Chat[]>, // per connection, filled on first change
  current: {} as Record<string, string>, // the open conversation per connection; '' = a new one, unset = the latest
  busy: false,
  steps: [] as Step[], // what the current question is going through; the last one is running
  err: '',
});

const at = () => JSON.stringify([ws.conn.id, ws.dbName, ws.schemas.current]);

export const chats = (): Chat[] => ai.lists[ws.conn.id] ?? loadChats(ws.conn.id);

export function openChat(): Chat | undefined {
  const all = chats(), id = ai.current[ws.conn.id];
  return id === undefined ? newest(all)[0] : all.find((c) => c.id === id);
}

/** What Explain and Optimize work on: the editor's query or the chat's latest one. Full screen hides the editor, so there the chat's comes first. */
export function target(): string | undefined {
  const editor = ws.cur?.sql.trim() || undefined;
  const replied = openChat()?.msgs.filter((m) => m.role === 'assistant').flatMap((m) => parts(m.show)).filter((p) => p.code).at(-1)?.text;
  return ai.full ? (replied ?? editor) : (editor ?? replied);
}

export function selectChat(id: string) {
  ai.current[ws.conn.id] = id;
  ai.err = '';
}

function persist(conn: string) {
  try {
    storeChats(conn, $state.snapshot(ai.lists[conn]));
  } catch {
    ai.err = "Couldn't save the conversation: storage is full. Delete some old ones.";
  }
}

export function togglePin(id: string) {
  const conn = ws.conn.id;
  ai.lists[conn] = chats().map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c));
  persist(conn);
}

export function deleteChat(id: string) {
  const conn = ws.conn.id;
  ai.lists[conn] = chats().filter((c) => c.id !== id);
  if (ai.current[conn] === id) ai.current[conn] = '';
  persist(conn);
}

export async function saveSettings(url: string, model: string, key: string) {
  if (key) {
    await api.aiSetKey(url, key);
    localStorage.setItem('querydb.ai.keys', JSON.stringify([...new Set([...keyUrls(), url])]));
  }
  ai.url = url;
  ai.model = model;
  ai.err = '';
  localStorage.setItem('querydb.ai.url', url);
  localStorage.setItem('querydb.ai.model', model);
}

/** Forgets the server, model, saved keys and every connection's conversations. `urls`: more addresses that may hold a key. */
export async function resetAll(urls: string[]) {
  for (const url of new Set([...keyUrls(), ...urls, ai.url])) await api.aiSetKey(url, ''); // first: if it fails, nothing else is lost
  clearChats();
  for (const k of ['url', 'model', 'keys']) localStorage.removeItem(`querydb.ai.${k}`);
  Object.assign(ai, { url: DEFAULT_URL, model: '', lists: {}, current: {}, steps: [], err: '' });
}

// Columns already read, forgotten when the sidebar list is reloaded (refresh, other database or schema).
const read = new WeakMap<object, Map<string, Table>>();
// ponytail: fixed size limit, tables named in the question first. A schema search would be the upgrade for huge databases.
const MAX_CHARS = 24_000;

async function schema(text: string, withIndexes: boolean, asked: string) {
  const objs = ws.objs;
  const all = objs.filter((o) => o.kind !== 'function').map((o) => o.name);
  const known = read.get(objs) ?? new Map<string, Table>();
  read.set(objs, known);
  const words = new Set(text.toLowerCase().match(/\w+/g));
  const tables: Table[] = [];
  let size = 0;
  const slot = ai.steps.push({ label: 'Finding tables' }) - 1;
  for (const name of mentionedFirst(all, text)) {
    if (size > MAX_CHARS) break;
    if (at() !== asked) throw new Error('The connection changed. Ask again.'); // reads go to the current one
    let t = known.get(name);
    if (!t) {
      ai.steps[slot] = { label: `Reading columns of ${name}` };
      const s = await api.structure(name).catch(() => null);
      if (!s) continue;
      t = { name, columns: s.rows.map((r) => [r[0], r[1], r[4]].filter(Boolean).join(' ')) };
      known.set(name, t);
    }
    if (withIndexes && words.has(name.toLowerCase())) {
      const step = ai.steps.push({ label: `Checking indexes on ${name}` }) - 1;
      const ix = await api.indexes(name).catch(() => null);
      t = { ...t, indexes: ix?.rows.map((r) => `${r[0]} (${r[1]})${r[2] === 'YES' ? ' unique' : ''}`) };
      ai.steps[step] = { label: `Checked indexes on ${name}`, detail: t.indexes?.join('\n') || 'None' };
    }
    size += name.length + t.columns.join().length + (t.indexes?.join().length ?? 0);
    tables.push(t);
  }
  ai.steps[slot] = { label: `Read ${tables.length} ${tables.length === 1 ? 'table' : 'tables'}`, detail: tables.map((t) => t.name).join(', ') };
  return { all, tables };
}

/** Sends a typed question, or one of the actions on the current query. Returns false if nothing was added to the chat. */
export async function send(question: string, action?: Action): Promise<boolean> {
  const q = ws.cur;
  const ask = action ? ASK[action] : question.trim();
  if (ai.busy || !ask) return false;
  ai.open = true;
  if (!ai.model) return void (ai.err = 'Choose a server and model first.'), false;
  const sql = action === 'explain' || action === 'optimize' ? target() : q?.sql.trim(); // before the chat changes
  const error = action === 'fix' ? q?.err : '';
  const content = [ask, sql && `Current query:\n\`\`\`\n${sql}\n\`\`\``, error && `Error:\n${error}`].filter(Boolean).join('\n\n');
  const conn = ws.conn.id, asked = at();
  ai.lists[conn] ??= loadChats(conn);
  const list = ai.lists[conn]; // read back: `??=` itself hands out the plain array, which the panel can't see change
  let id = openChat()?.id;
  if (!id) {
    id = crypto.randomUUID();
    list.push({ id, title: title(ask), at: 0, db: ws.dbName ?? '', msgs: [] });
  }
  ai.current[conn] = id;
  const chat = list.find((c) => c.id === id)!; // the stored (reactive) copy
  chat.msgs.push({ role: 'user', content, show: ask });
  chat.at = Math.floor(Date.now() / 1000);
  const started = performance.now();
  ai.busy = true;
  ai.steps = [];
  ai.err = '';
  try {
    const { all, tables } = await ws.track(schema(content, action === 'optimize', asked));
    ai.steps.push({ label: 'Thinking' });
    const history = chat.msgs.slice(-9).map(({ role, content }) => ({ role, content }));
    const reply = await api.aiChat(ai.url, ai.model, [{ role: 'system', content: systemPrompt(ws.conn.driver, all, tables) }, ...history]);
    ai.steps[ai.steps.length - 1] = { label: `Asked ${ai.model}`, detail: ai.url };
    const work = { ms: Math.round(performance.now() - started), steps: $state.snapshot(ai.steps) };
    chat.msgs.push({ role: 'assistant', content: reply, show: reply, work });
    chat.at = Math.floor(Date.now() / 1000);
    persist(conn);
    return true;
  } catch (e) {
    chat.msgs.pop(); // the question stays in the box to retry
    if (!chat.msgs.length) {
      ai.lists[conn] = ai.lists[conn].filter((c) => c.id !== id);
      ai.current[conn] = '';
    }
    ai.err = errMsg(e);
    return false;
  } finally {
    ai.busy = false;
  }
}
