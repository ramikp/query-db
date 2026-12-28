// The AI panel's state: server settings (localStorage; the key is in the OS password store) and the saved
// conversations of each connection (ai-chats.ts). Names, types, indexes, your question, the current query and
// (for Fix) its error are sent. So are the first rows of what the assistant's own read queries return, unless "Share rows" is off.
import { canRun, isRead, language, mentionedFirst, parts, schemaText, type Table } from './ai';
import { assistant, quality, QUALITY_GOAL, QUALITY_ID, toolLoop, type AgentResult, type Intent, type ToolCtx } from './agents';
import { clearChats, loadChats, storeChats, title, type Chat, type Step } from './ai-chats';
import { api, errMsg, toCsv } from './api';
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

/** A saved server and the model used on it. One per address: that is also how its key is stored. */
export type Server = { url: string; model: string; name?: string }; // name: what the user calls it
function savedServers(): Server[] {
  const list = localStorage.getItem('querydb.ai.servers');
  if (list) return JSON.parse(list);
  const model = localStorage.getItem('querydb.ai.model'); // the single server of earlier versions
  return model ? [{ url: localStorage.getItem('querydb.ai.url') ?? DEFAULT_URL, model }] : [];
}

export const ai = $state({
  open: false,
  full: false, // the panel covers the sidebar and tabs
  servers: savedServers(),
  url: localStorage.getItem('querydb.ai.url') ?? DEFAULT_URL, // url and model: the server in use
  model: localStorage.getItem('querydb.ai.model') ?? '',
  rows: localStorage.getItem('querydb.ai.rows') !== '0', // result rows may go to the model
  lists: {} as Record<string, Chat[]>, // per connection, filled on first change
  current: {} as Record<string, string>, // the open conversation per connection; '' or unset = a new one
  seen: {} as Record<string, number>, // the session (ws.session) each connection's `current` was chosen in; an older one is forgotten
  pinned: [] as string[], // tables the user added as context: they go to the model first
  busy: false,
  stopping: false, // Stop was pressed; the call in flight finishes, then the run ends
  steps: [] as Step[], // what the current question is going through; the last one is running
  err: '',
});

const at = () => JSON.stringify([ws.conn.id, ws.dbName, ws.schemas.current]);

export const chats = (): Chat[] => ai.lists[ws.conn.id] ?? loadChats(ws.conn.id);

/** The open conversation. A connection opened afresh starts a new one; the saved ones stay in the list. */
export function openChat(): Chat | undefined {
  const conn = ws.conn.id, id = ai.seen[conn] === ws.session(conn) ? ai.current[conn] : '';
  return chats().find((c) => c.id === id);
}

function choose(conn: string, id: string) {
  ai.current[conn] = id;
  ai.seen[conn] = ws.session(conn);
}

/** What Explain and Optimize work on: the editor's query or the chat's latest one. Full screen hides the editor, so there the chat's comes first. */
export function target(): string | undefined {
  const editor = ws.cur?.sql.trim() || undefined;
  const replied = openChat()?.msgs.filter((m) => m.role === 'assistant').flatMap((m) => parts(m.show)).filter((p) => p.code).at(-1)?.text;
  return ai.full ? (replied ?? editor) : (editor ?? replied);
}

export function selectChat(id: string) {
  choose(ws.conn.id, id);
  ai.err = '';
}

function persist(conn: string) {
  storeChats(conn, $state.snapshot(ai.lists[conn]));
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

export async function saveSettings(url: string, model: string, key: string, rows: boolean, name = '') {
  if (key) {
    await api.aiSetKey(url, key);
    localStorage.setItem('querydb.ai.keys', JSON.stringify([...new Set([...keyUrls(), url])]));
  }
  const next = { url, model, ...(name.trim() && { name: name.trim() }) };
  storeServers(ai.servers.some((s) => s.url === url) ? ai.servers.map((s) => (s.url === url ? next : s)) : [...ai.servers, next]);
  ai.rows = rows;
  localStorage.setItem('querydb.ai.rows', rows ? '1' : '0');
  useServer(url);
}

/** The Share rows switch applies on its own, whatever the form shows. */
export function setRows(on: boolean) {
  ai.rows = on;
  localStorage.setItem('querydb.ai.rows', on ? '1' : '0');
}

function storeServers(servers: Server[]) {
  ai.servers = servers;
  localStorage.setItem('querydb.ai.servers', JSON.stringify(servers));
}

/** Makes a saved server the one questions go to. */
export function useServer(url: string) {
  const s = ai.servers.find((x) => x.url === url);
  if (!s) return;
  ai.url = s.url;
  ai.model = s.model;
  ai.err = '';
  localStorage.setItem('querydb.ai.url', s.url);
  localStorage.setItem('querydb.ai.model', s.model);
}

/** Forgets the servers, models, saved keys and every connection's conversations. `urls`: more addresses that may hold a key. */
export async function resetAll(urls: string[]) {
  for (const url of new Set([...keyUrls(), ...urls, ...ai.servers.map((s) => s.url), ai.url])) await api.aiSetKey(url, ''); // first: if it fails, nothing else is lost
  clearChats();
  for (const k of ['url', 'model', 'keys', 'rows', 'servers']) localStorage.removeItem(`querydb.ai.${k}`);
  Object.assign(ai, { servers: [], url: DEFAULT_URL, model: '', rows: true, lists: {}, current: {}, seen: {}, steps: [], err: '' });
}

// Columns already read, forgotten when the sidebar list is reloaded (refresh, other database or schema).
const read = new WeakMap<object, Map<string, Table>>();
// ponytail: fixed size limit, tables named in the question first. A schema search would be the upgrade for huge databases.
const MAX_CHARS = 24_000;

/** One table's columns (name, type, key), from the cache or the database. */
async function columnsOf(known: Map<string, Table>, name: string): Promise<Table> {
  let t = known.get(name);
  if (!t) {
    const s = await api.structure(name);
    t = { name, columns: s.rows.map((r) => [r[0], r[1], r[4]].filter(Boolean).join(' ')) };
    known.set(name, t);
  }
  return t;
}

async function schema(text: string, withIndexes: boolean, asked: string) {
  const objs = ws.objs;
  const all = objs.filter((o) => o.kind !== 'function').map((o) => o.name);
  const known = read.get(objs) ?? new Map<string, Table>();
  read.set(objs, known);
  const words = new Set(text.toLowerCase().match(/\w+/g));
  const tables: Table[] = [];
  let size = 0;
  const slot = ai.steps.push({ label: 'Looking at your tables' }) - 1;
  const pins = ai.pinned.filter((n) => all.includes(n));
  for (const name of [...pins, ...mentionedFirst(all.filter((n) => !pins.includes(n)), text)]) {
    if (size > MAX_CHARS && !pins.includes(name)) break;
    if (at() !== asked) throw new Error('The connection changed. Ask again.'); // reads go to the current one
    if (!known.has(name)) ai.steps[slot] = { label: `Reading columns of ${name}` };
    let t = await columnsOf(known, name).catch(() => null);
    if (!t) continue;
    if (withIndexes && words.has(name.toLowerCase())) {
      const step = ai.steps.push({ label: `Checking indexes on ${name}` }) - 1;
      const ix = await api.indexes(name).catch(() => null);
      t = { ...t, indexes: ix?.rows.map((r) => `${r[0]} (${r[1]})${r[2] === 'YES' ? ' unique' : ''}`) };
      ai.steps[step] = { label: `Checked indexes on ${name}`, detail: t.indexes?.join('\n') || 'None' };
    }
    size += name.length + t.columns.join().length + (t.indexes?.join().length ?? 0);
    tables.push(t);
  }
  ai.steps[slot] = { label: `Checked the structure of ${tables.length} ${tables.length === 1 ? 'table' : 'tables'}`, detail: tables.map((t) => t.name).join(', ') };
  return { all, tables };
}

// CSV files the assistant made (or that a reopened chat remakes), by query text. They wait in memory until Download.
export type File = { busy?: boolean; csv?: string; rows?: number; err?: string; saved?: string };
export const files = $state<Record<string, File>>({});

/** Runs `sql` without a limit and keeps the CSV. Once per query: closing and reopening the app makes it again. */
export function prepare(sql: string): Promise<void> {
  if (files[sql] && !files[sql].err) return Promise.resolve(); // a failed one tries again
  files[sql] = { busy: true };
  const f = files[sql];
  return api.runQuery(sql, 0).then(
    (p) => { f.csv = toCsv(p.grid); f.rows = p.grid.rows.length; f.busy = false; },
    (e) => { f.err = errMsg(e); f.busy = false; },
  );
}

const MAX_ROWS = 30; // rows of a result the model sees
const MAX_CELL = 200;
const REFUSED = 'Refused: only one plain read query (SELECT, WITH, SHOW, EXPLAIN, DESCRIBE, VALUES) can be run here.';

export function stopRun() {
  if (ai.busy) ai.stopping = true;
}

// Servers that rejected `tools`, by url and model: they get the graph without trying again.
const noTools = new Set<string>();

/** Runs the assistant with the app's model, read-only query runner and step list: the tool loop, or else the graph. */
async function runAssistant(question: string, forced: Intent | undefined, history: string, all: string[], tables: Table[], asked: string, agent?: typeof QUALITY_ID): Promise<AgentResult> {
  const driver = ws.conn.driver, hist = ws.hist; // the connection it runs on
  const same = () => {
    if (at() !== asked) throw new Error('The connection changed. Ask again.');
  };
  const server = ai.url + ai.model;
  const known = read.get(ws.objs)!; // filled by schema() just before
  const ctx: ToolCtx = {
    lang: language(driver),
    schema: schemaText(all, tables),
    history,
    canRun: canRun(driver),
    forced,
    chat: async (system, user) => {
      const m = await api.aiChat(ai.url, ai.model, [{ role: 'system', content: system }, { role: 'user', content: user }], undefined, agent); // only an agent's calls carry its id
      return m.content ?? '';
    },
    turn: (messages, tools) => {
      same(); // one connection's results don't go on after a switch
      return api.aiChat(ai.url, ai.model, messages, tools);
    },
    describe: async (table) => {
      same();
      const name = all.find((n) => n === table) ?? all.find((n) => n.toLowerCase() === table.toLowerCase());
      if (!name) throw new Error(`There is no table "${table}".`);
      return schemaText([], [await columnsOf(known, name)]).split('\n').slice(1).join('\n');
    },
    run: async (sql) => {
      same();
      if (!isRead(sql)) throw new Error(REFUSED);
      try {
        const p = await api.runQuery(sql, MAX_ROWS);
        hist.remember(sql, true, `${p.total ?? p.grid.rows.length} rows`, p.ms, 'Assistant');
        const cut = (v: string | null) => (v && v.length > MAX_CELL ? `${v.slice(0, MAX_CELL)}…` : v);
        return { columns: p.grid.columns, rows: ai.rows ? p.grid.rows.map((r) => r.map(cut)) : [], count: p.total ?? String(p.grid.rows.length) };
      } catch (e) {
        hist.remember(sql, false, errMsg(e).split('\n')[0], undefined, 'Assistant');
        throw new Error(errMsg(e));
      }
    },
    exportCsv: async (sql) => {
      same();
      if (!isRead(sql)) throw new Error(REFUSED);
      await prepare(sql);
      if (!files[sql]?.csv) throw new Error(files[sql]?.err ?? 'The export failed.');
      return String(files[sql].rows ?? 0);
    },
    begin: (label) => void ai.steps.push({ label }),
    finish: (label, detail) => void (ai.steps[ai.steps.length - 1] = { label, detail }),
    stopped: () => ai.stopping,
  };
  if (agent) return quality({ ...ctx, sharesRows: ai.rows }, question);
  if (!forced && ctx.canRun && !noTools.has(server)) {
    const answer = await toolLoop(ctx, question);
    if (answer) return answer;
    noTools.add(server);
    ai.steps.pop(); // the rejected call
  }
  return assistant(ctx, question);
}

/** The earlier messages of a chat as text for the prompts (the newest few; the question being asked is not among them). */
function historyText(msgs: { role: string; content: string; show: string }[]): string {
  const lines = msgs.slice(-6).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${(m.role === 'user' ? m.show : m.content).slice(0, 600)}`);
  return lines.length ? `Earlier in this conversation:\n${lines.join('\n')}\n\n` : '';
}

/**
 * Sends a typed question, one of the actions on the current query, or a goal for an agent (empty: its own goal).
 * Returns false if nothing was added to the chat.
 */
export async function send(question: string, action?: Action, agent?: typeof QUALITY_ID): Promise<boolean> {
  const q = ws.cur;
  const typed = question.trim();
  const ask = action ? ASK[action] : agent ? typed || QUALITY_GOAL : typed;
  if (ai.busy || !ask || (agent && !canRun(ws.conn.driver))) return false;
  ai.open = true;
  if (!ai.model) return void (ai.err = 'Choose a server and model first.'), false;
  const sql = agent ? '' : action === 'explain' || action === 'optimize' ? target() : q?.sql.trim(); // before the chat changes
  const error = action === 'fix' ? q?.err : '';
  const content = [ask, sql && `Current query:\n\`\`\`\n${sql}\n\`\`\``, error && `Error:\n${error}`].filter(Boolean).join('\n\n');
  const conn = ws.conn.id, asked = at();
  ai.lists[conn] ??= loadChats(conn);
  const list = ai.lists[conn]; // read back: `??=` itself hands out the plain array, which the panel can't see change
  let id = openChat()?.id;
  if (!id) {
    id = crypto.randomUUID();
    list.push({ id, title: agent ? 'Data quality check' : action ? { explain: 'Explain query', optimize: 'Optimize query', fix: 'Fix query error' }[action] : title(ask), at: 0, db: ws.dbName ?? '', msgs: [] });
  }
  choose(conn, id);
  const chat = list.find((c) => c.id === id)!; // the stored (reactive) copy
  const history = historyText(chat.msgs); // before the new question is added
  const show = !agent ? ask : typed ? `Data quality check: ${typed}` : 'Data quality check';
  chat.msgs.push({ role: 'user', content, show });
  chat.at = Math.floor(Date.now() / 1000);
  const started = performance.now();
  ai.busy = true;
  ai.stopping = false;
  ai.steps = [];
  ai.err = '';
  try {
    const { all, tables } = await ws.track(schema(content, action === 'optimize', asked));
    const answer = await ws.track(runAssistant(content, action || !canRun(ws.conn.driver) ? 'answer' : undefined, history, all, tables, asked, agent));
    const reply = answer.text.trim() || (answer.exports.length ? 'The file is ready.' : 'The model sent no answer. Try asking again.');
    const work = { ms: Math.round(performance.now() - started), steps: $state.snapshot(ai.steps) };
    chat.msgs.push({ role: 'assistant', content: reply, show: reply, work, exports: answer.exports });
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
    ai.stopping = false;
  }
}
