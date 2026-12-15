// The AI panel's state: server settings (localStorage; the key is in the OS password store) and the saved
// conversations of each connection (ai-chats.ts). Only names, types, indexes, your question, the
// current query and (for Fix) its error are sent. Never rows.
import { mentionedFirst, systemPrompt, type Table } from './ai';
import { loadChats, newest, storeChats, title, type Chat } from './ai-chats';
import { api, errMsg } from './api';
import { ws } from './workspace.svelte';

export type Action = 'explain' | 'optimize' | 'fix';

const ASK: Record<Action, string> = {
  explain: 'Explain what this query does.',
  optimize: 'How can this query be made faster? Include indexes worth adding.',
  fix: 'This query failed. Say what is wrong and give the corrected query.',
};

export const ai = $state({
  open: false,
  url: localStorage.getItem('querydb.ai.url') ?? 'http://localhost:11434/v1',
  model: localStorage.getItem('querydb.ai.model') ?? '',
  lists: {} as Record<string, Chat[]>, // per connection, filled on first change
  current: {} as Record<string, string>, // the open conversation per connection; '' = a new one, unset = the latest
  busy: false,
  err: '',
});

const at = () => JSON.stringify([ws.conn.id, ws.dbName, ws.schemas.current]);

export const chats = (): Chat[] => ai.lists[ws.conn.id] ?? loadChats(ws.conn.id);

export function openChat(): Chat | undefined {
  const all = chats(), id = ai.current[ws.conn.id];
  return id === undefined ? newest(all)[0] : all.find((c) => c.id === id);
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

export function deleteChat(id: string) {
  const conn = ws.conn.id;
  ai.lists[conn] = chats().filter((c) => c.id !== id);
  if (ai.current[conn] === id) ai.current[conn] = '';
  persist(conn);
}

export async function saveSettings(url: string, model: string, key: string) {
  if (key) await api.aiSetKey(url, key);
  ai.url = url;
  ai.model = model;
  ai.err = '';
  localStorage.setItem('querydb.ai.url', url);
  localStorage.setItem('querydb.ai.model', model);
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
  for (const name of mentionedFirst(all, text)) {
    if (size > MAX_CHARS) break;
    if (at() !== asked) throw new Error('The connection changed. Ask again.'); // reads go to the current one
    let t = known.get(name);
    if (!t) {
      const s = await api.structure(name).catch(() => null);
      if (!s) continue;
      t = { name, columns: s.rows.map((r) => [r[0], r[1], r[4]].filter(Boolean).join(' ')) };
      known.set(name, t);
    }
    if (withIndexes && words.has(name.toLowerCase())) {
      const ix = await api.indexes(name).catch(() => null);
      t = { ...t, indexes: ix?.rows.map((r) => `${r[0]} (${r[1]})${r[2] === 'YES' ? ' unique' : ''}`) };
    }
    size += name.length + t.columns.join().length + (t.indexes?.join().length ?? 0);
    tables.push(t);
  }
  return { all, tables };
}

/** Sends a typed question, or one of the actions on the current query. Returns false if nothing was added to the chat. */
export async function send(question: string, action?: Action): Promise<boolean> {
  const q = ws.cur;
  const ask = action ? ASK[action] : question.trim();
  if (ai.busy || !ask) return false;
  ai.open = true;
  if (!ai.model) return void (ai.err = 'Choose a server and model first.'), false;
  const sql = q?.sql.trim();
  const error = action === 'fix' ? q?.err : '';
  const content = [ask, sql && `Current query:\n\`\`\`\n${sql}\n\`\`\``, error && `Error:\n${error}`].filter(Boolean).join('\n\n');
  const conn = ws.conn.id, asked = at();
  const list = (ai.lists[conn] ??= loadChats(conn));
  let id = openChat()?.id;
  if (!id) {
    id = crypto.randomUUID();
    list.push({ id, title: title(ask), at: 0, db: ws.dbName ?? '', msgs: [] });
  }
  ai.current[conn] = id;
  const chat = list.find((c) => c.id === id)!; // the stored (reactive) copy
  chat.msgs.push({ role: 'user', content, show: ask });
  chat.at = Math.floor(Date.now() / 1000);
  ai.busy = true;
  ai.err = '';
  try {
    const { all, tables } = await ws.track(schema(content, action === 'optimize', asked));
    const history = chat.msgs.slice(-9).map(({ role, content }) => ({ role, content }));
    const reply = await api.aiChat(ai.url, ai.model, [{ role: 'system', content: systemPrompt(ws.conn.driver, all, tables) }, ...history]);
    chat.msgs.push({ role: 'assistant', content: reply, show: reply });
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
