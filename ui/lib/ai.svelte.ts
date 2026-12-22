// The AI panel's state: server settings (localStorage; the key is in the OS password store) and the saved
// conversations of each connection (ai-chats.ts). Names, types, indexes, your question, the current query and
// (for Fix) its error are sent. So are the first rows of what the assistant's own read queries return, unless "Share rows" is off.
import { canUseTools, isRead, language, mentionedFirst, parts, schemaText, systemPrompt, TOOLS, type Table } from './ai';
import { AGENTS, graphs, type AgentId, type AgentResult, type Ctx } from './agents';
import { clearChats, loadChats, newest, storeChats, title, type Chat, type Step } from './ai-chats';
import { api, errMsg, toCsv, type AiMessage } from './api';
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
  agentModel: localStorage.getItem('querydb.ai.agentModel') ?? '', // what agents use; empty: the chat model
  rows: localStorage.getItem('querydb.ai.rows') !== '0', // result rows may go to the model
  lists: {} as Record<string, Chat[]>, // per connection, filled on first change
  current: {} as Record<string, string>, // the open conversation per connection; '' = a new one, unset = the latest
  busy: false,
  stopping: false, // Stop was pressed; the call in flight finishes, then the run ends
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

export async function saveSettings(url: string, model: string, key: string, rows: boolean, agentModel: string) {
  if (key) {
    await api.aiSetKey(url, key);
    localStorage.setItem('querydb.ai.keys', JSON.stringify([...new Set([...keyUrls(), url])]));
  }
  ai.url = url;
  ai.model = model;
  ai.rows = rows;
  ai.agentModel = agentModel;
  ai.err = '';
  localStorage.setItem('querydb.ai.url', url);
  localStorage.setItem('querydb.ai.model', model);
  localStorage.setItem('querydb.ai.rows', rows ? '1' : '0');
  localStorage.setItem('querydb.ai.agentModel', agentModel);
}

/** Forgets the server, model, saved keys and every connection's conversations. `urls`: more addresses that may hold a key. */
export async function resetAll(urls: string[]) {
  for (const url of new Set([...keyUrls(), ...urls, ai.url])) await api.aiSetKey(url, ''); // first: if it fails, nothing else is lost
  clearChats();
  for (const k of ['url', 'model', 'keys', 'rows', 'agentModel']) localStorage.removeItem(`querydb.ai.${k}`);
  Object.assign(ai, { url: DEFAULT_URL, model: '', agentModel: '', rows: true, lists: {}, current: {}, steps: [], err: '' });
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

const MAX_ROUNDS = 5; // model calls per question; the last one has no tools, so it must answer
const MAX_ROWS = 30; // rows of a result the model sees
const MAX_CELL = 200;
const REFUSED = 'Refused: only one plain read query (SELECT, WITH, SHOW, EXPLAIN, DESCRIBE, VALUES) can be run here. For anything else, show the SQL in a code block and let the user run it.';
// Servers that rejected `tools`, by url and model: they get the plain flow without trying again.
const noTools = new Set<string>();

/** Runs one tool call for the model. Returns what the model reads, and the step to show. */
async function runTool(name: string, args: string, exports: string[], hist: typeof ws.hist): Promise<{ out: string; step: Step }> {
  let sql = '';
  try { sql = String(JSON.parse(args).sql ?? '').trim(); } catch { /* reported below */ }
  const shown = name === 'export_csv' ? 'CSV export' : 'Query';
  if (!sql) return { out: 'Error: this tool needs {"sql": "..."}.', step: { label: `${shown} skipped`, detail: 'No query given' } };
  if (!isRead(sql)) return { out: REFUSED, step: { label: `${shown} refused`, detail: `${sql}\n\nNot a single plain read query.` } };
  try {
    if (name === 'export_csv') {
      await prepare(sql);
      if (!files[sql]?.csv) throw new Error(files[sql]?.err ?? 'The export failed.');
      const n = files[sql].rows ?? 0;
      if (!exports.includes(sql)) exports.push(sql);
      return { out: `Done. The file has ${n} row${n === 1 ? '' : 's'}; the user sees a Download button.`, step: { label: `Made CSV · ${n.toLocaleString()} row${n === 1 ? '' : 's'}`, detail: sql } };
    }
    const p = await api.runQuery(sql, MAX_ROWS);
    hist.remember(sql, true, `${p.total ?? p.grid.rows.length} rows`, p.ms, 'Assistant');
    const count = p.total ?? String(p.grid.rows.length);
    const cut = (v: string | null) => (v && v.length > MAX_CELL ? `${v.slice(0, MAX_CELL)}…` : v);
    const result = ai.rows
      ? { columns: p.grid.columns, rows: p.grid.rows.map((r) => r.map(cut)), rowCount: count, note: p.total ? `Only the first ${p.grid.rows.length} rows are shown.` : undefined }
      : { columns: p.grid.columns, rowCount: count, note: 'The user keeps result rows private, so none are shown.' };
    return { out: JSON.stringify(result), step: { label: `Ran query · ${count} row${count === '1' ? '' : 's'}`, detail: sql } };
  } catch (e) {
    if (name !== 'export_csv') hist.remember(sql, false, errMsg(e).split('\n')[0], undefined, 'Assistant');
    return { out: `Error: ${errMsg(e)}`, step: { label: `${shown} failed`, detail: `${sql}\n\n${errMsg(e)}` } };
  }
}

/** The tool-calling flow. Returns null if the server doesn't take `tools`, so the plain flow can answer instead. */
async function withTools(system: string, history: { role: string; content: string }[], asked: string): Promise<{ text: string; exports: string[] } | null> {
  const msgs: object[] = [{ role: 'system', content: system }, ...history];
  const exports: string[] = [];
  const hist = ws.hist; // the connection the queries run on
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (ai.stopping) return { text: 'Stopped.', exports };
    ai.steps.push({ label: 'Thinking' });
    let m: AiMessage;
    try {
      m = await api.aiChat(ai.url, ai.model, msgs, round < MAX_ROUNDS - 1 ? TOOLS : undefined);
    } catch (e) {
      if (round === 0 && /tool|function/i.test(errMsg(e))) {
        noTools.add(ai.url + ai.model);
        ai.steps.pop();
        return null;
      }
      throw e;
    }
    ai.steps[ai.steps.length - 1] = { label: `Asked ${ai.model}`, detail: ai.url };
    const calls = m.tool_calls ?? [];
    if (!calls.length) return { text: m.content ?? '', exports };
    msgs.push({ role: 'assistant', content: m.content, tool_calls: calls });
    for (const c of calls) {
      if (at() !== asked) throw new Error('The connection changed. Ask again.'); // queries go to the current one
      ai.steps.push({ label: c.function.name === 'export_csv' ? 'Making a CSV file' : 'Running a query' });
      const { out, step } = await runTool(c.function.name, c.function.arguments, exports, hist);
      ai.steps[ai.steps.length - 1] = step;
      msgs.push({ role: 'tool', tool_call_id: c.id, content: out });
    }
  }
  return { text: '', exports }; // not reached: the last round has no tools
}

export function stopRun() {
  if (ai.busy) ai.stopping = true;
}

/** Runs an agent's graph with the app's model, read-only query runner and step list. */
function runAgent(id: AgentId, goal: string, all: string[], tables: Table[], asked: string): Promise<AgentResult> {
  const driver = ws.conn.driver, hist = ws.hist; // the connection it runs on
  const ctx: Ctx = {
    lang: language(driver),
    schema: schemaText(all, tables),
    chat: async (system, user) => {
      const m = await api.aiChat(ai.url, ai.agentModel || ai.model, [{ role: 'system', content: system }, { role: 'user', content: user }], undefined, id);
      return m.content ?? '';
    },
    run: async (sql) => {
      if (at() !== asked) throw new Error('The connection changed. Ask again.');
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
    begin: (label) => void ai.steps.push({ label }),
    finish: (label, detail) => void (ai.steps[ai.steps.length - 1] = { label, detail }),
    stopped: () => ai.stopping,
  };
  return graphs[id](ctx, goal);
}

/**
 * Sends a typed question, or one of the actions on the current query, or runs an agent (`question` is its goal; empty uses
 * the agent's own). Returns false if nothing was added to the chat.
 */
export async function send(question: string, action?: Action, agentId?: AgentId): Promise<boolean> {
  const q = ws.cur;
  const agent = AGENTS.find((a) => a.id === agentId);
  const ask = action ? ASK[action] : question.trim() || agent?.goal || '';
  if (ai.busy || !ask) return false;
  ai.open = true;
  if (!ai.model) return void (ai.err = 'Choose a server and model first.'), false;
  if (agent && !canUseTools(ws.conn.driver)) return void (ai.err = `${agent.name} works on SQL connections.`), false;
  const show = agent ? `${agent.name}: ${ask}` : ask;
  const sql = agent ? undefined : action === 'explain' || action === 'optimize' ? target() : q?.sql.trim(); // before the chat changes
  const error = action === 'fix' ? q?.err : '';
  const content = [ask, sql && `Current query:\n\`\`\`\n${sql}\n\`\`\``, error && `Error:\n${error}`].filter(Boolean).join('\n\n');
  const conn = ws.conn.id, asked = at();
  ai.lists[conn] ??= loadChats(conn);
  const list = ai.lists[conn]; // read back: `??=` itself hands out the plain array, which the panel can't see change
  let id = openChat()?.id;
  if (!id) {
    id = crypto.randomUUID();
    list.push({ id, title: title(show), at: 0, db: ws.dbName ?? '', msgs: [] });
  }
  ai.current[conn] = id;
  const chat = list.find((c) => c.id === id)!; // the stored (reactive) copy
  chat.msgs.push({ role: 'user', content, show });
  chat.at = Math.floor(Date.now() / 1000);
  const started = performance.now();
  ai.busy = true;
  ai.stopping = false;
  ai.steps = [];
  ai.err = '';
  try {
    const { all, tables } = await ws.track(schema(content, action === 'optimize', asked));
    const history = chat.msgs.slice(-9).map(({ role, content }) => ({ role, content }));
    const driver = ws.conn.driver;
    let answer: { text: string; exports?: string[] } | null = null;
    if (agent) {
      answer = { ...(await ws.track(runAgent(agent.id, ask, all, tables, asked))), exports: [] };
    } else if (canUseTools(driver) && !noTools.has(ai.url + ai.model)) {
      answer = await ws.track(withTools(systemPrompt(driver, all, tables, true, ai.rows), history, asked));
    }
    if (!answer) {
      ai.steps.push({ label: 'Thinking' });
      const reply = await api.aiChat(ai.url, ai.model, [{ role: 'system', content: systemPrompt(driver, all, tables) }, ...history]);
      ai.steps[ai.steps.length - 1] = { label: `Asked ${ai.model}`, detail: ai.url };
      answer = { text: reply.content ?? '' };
    }
    const { exports } = answer;
    const reply = answer.text.trim() || (exports?.length ? 'The file is ready.' : 'The model sent no answer. Try asking again.');
    const work = { ms: Math.round(performance.now() - started), steps: $state.snapshot(ai.steps) };
    chat.msgs.push({ role: 'assistant', content: reply, show: reply, work, ...(exports && { exports }) });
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
