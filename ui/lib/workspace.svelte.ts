// Workspace state, shared by the Workspace page and its components (they import `ws` and read / change it directly).
// One workspace is open at a time: the page calls ws.open(conn) when it mounts.
import { api, errMsg, type Conn, type Grid as G } from './api';
import { QueryHistory } from './history.svelte';
import { counts, summary, type Pending } from './pending';
import { ask } from '@tauri-apps/plugin-dialog';
import type { Layout } from './diagram';
import { general, prefs } from './prefs.svelte';
import { duration } from './kinds';
import { getItem, removeItem, setItem } from './store';
import { idColumn, nextColumnName, typesFor, untitledName, type TableColumn } from './sql';

export const RO = 'Read-only: unlock in the header to change';

export type Obj = { name: string; kind: string };
export type View = 'data' | 'structure' | 'indexes' | 'ddl' | 'diagram';
export type Choice = { current: string | null; all: string[] }; // databases or schemas: current + all
/** One open table (or view / collection): each tab keeps its own view, loaded rows and selection. */
export interface TableTab {
  id: number; type: 'table'; name: string; kind: string;
  preview: boolean; // single-click tab: the next single click reuses it; double-click keeps it
  view: View; page: number; more: boolean; // Data view: page shown (from 0, prefs.pageSize rows each); more: a next page exists
  res: G | null; total: string | null; err: string; info: string;
  ddl?: string; // the DDL view: the CREATE statement
  types: Record<string, string> | null; seq: number;
  pending?: Pending | null; // unsaved row changes (Data view), kept until saved or discarded
}
export interface QueryTab { id: number; type: 'query'; name: string; sql: string; req?: string; res: G | null; err: string; info: string; running: boolean; run?: string; edit?: { table: string; at: string }; pending?: Pending | null } // edit: where the result's cells can be changed; pending: unsaved changes to them
/** A New table tab: the form's state lives here, so it survives switching tabs or connections. */
export interface CreateTab {
  id: number; type: 'create';
  table: string; // the new table's name (the tab shows it)
  cols: TableColumn[];
  showSql: boolean;
}
/** The database diagram: every table and foreign key (one such tab at most). seq: bumped to reload it. */
export interface DiagramTab { id: number; type: 'diagram'; name: string; seq: number }
export type Tab = TableTab | QueryTab | CreateTab | DiagramTab;

/** How many unsaved row changes a tab holds. */
export const unsaved = (t: Tab) => (t.type === 'table' || t.type === 'query' ? counts(t.pending).all : 0);

/** A tab's label: a create tab shows the name being typed (untitled_table_1 at first), else "New table". */
export const tabLabel = (t: Tab, noun: string): string => (t.type === 'create' ? t.table.trim() || `New ${noun}` : t.name);

export const fmt = (n: string | number | null | undefined) => (n == null || n === '' || isNaN(+n) ? (n ?? '?') : (+n).toLocaleString());
/** "1–200 of 5,000 rows · 12 ms" (or 3.9 s, 1 m 5 s): the range is shown once there is more than one page. */
const rowsInfo = (from: number, n: number, total: string | null, ms: number) => {
  const all = total ?? (from === 0 ? String(n) : null);
  const range = n && (from > 0 || (all !== null && +all > n)) ? `${fmt(from + 1)}–${fmt(from + n)} of ` : '';
  return `${range}${all === null ? 'many' : fmt(all)} rows · ${duration(ms)}`;
};

export const loadTable = (t: TableTab) => ws.track(fetchTable(t));

async function fetchTable(t: TableTab) {
  const s = ++t.seq, name = t.name; // drops responses that arrive after a newer request for this tab
  if (t.view === 'diagram') return void (t.info = ''); // TableDiagram loads its own (seq tells it to)
  t.info = 'Loading…';
  try {
    if (t.view === 'ddl') {
      const text = await api.ddl(name);
      if (s !== t.seq) return;
      t.ddl = text;
      t.info = '';
    } else if (t.view !== 'data') {
      const grid = await (t.view === 'structure' ? api.structure(name) : api.indexes(name));
      if (s !== t.seq) return;
      t.res = grid;
      t.info = '';
    } else {
      // Column types come from the structure, once per tab. The total comes with the first page only, so it's kept.
      const size = prefs.pageSize, from = t.page * size;
      const [p, st] = await Promise.all([api.tableData(name, size, from), t.types ? null : api.structure(name).catch(() => null)]);
      if (s !== t.seq) return;
      if (st) t.types = Object.fromEntries(st.rows.map((r) => [r[0] ?? '', r[1] ?? '']));
      const n = p.grid.rows.length;
      if (from === 0) t.total = p.total ?? (n < size ? String(n) : null); // no count: a full page means maybe more
      t.res = p.grid;
      t.more = t.total !== null ? from + n < +t.total : n === size;
      t.info = rowsInfo(from, n, t.total, p.ms);
    }
    t.err = '';
  } catch (e) {
    if (s !== t.seq) return;
    t.err = errMsg(e);
    t.info = '';
  }
}

/** Data view: shows page `page` (from 0). */
export function goToPage(t: TableTab, page: number) {
  t.page = Math.max(0, page);
  loadTable(t);
}

/** A table tab's fields for showing `o` afresh. */
const blank = (o: Obj) => ({ name: o.name, kind: o.kind, view: (o.kind === 'table' && ['structure', 'indexes', 'ddl'].includes(general.defaultView) ? general.defaultView : 'data') as View, page: 0, more: false, res: null, total: null, err: '', info: '', types: null });

class Workspace {
  conn = $state.raw<Conn>(null!);
  hist = $state.raw<QueryHistory>(null!);
  objs = $state<Obj[]>([]); // tables, views, collections, functions
  objErr = $state('');
  filter = $state(''); // sidebar find box
  tabs = $state<Tab[]>([]);
  tab = $state<number | null>(null); // active tab id
  dbs = $state<Choice>({ current: null, all: [] }); // databases on this server
  schemas = $state<Choice>({ current: null, all: [] }); // Postgres schemas
  readOnly = $state(false);
  locking = $state(false);
  info = $state<{ version: string | null; size: string | null; uptime: string | null; tls: string | null } | null>(null);
  // Panels and dialogs
  showInfo = $state(false);
  pickingDb = $state(false); // Open database dialog
  histOpen = $state(localStorage.getItem('querydb.history') === 'open'); // docked panel: stays open across connections and launches
  dropping = $state<Obj | null>(null);
  truncating = $state<Obj | null>(null);
  // Focus requests: the editor / find box focus themselves when these change.
  pending = $state(0); // requests in flight: the progress line under the tabs shows while > 0
  status = $state(''); // shown in the path bar instead of the path while opening / refreshing
  focusTick = $state(0);
  findTick = $state(0);

  active = $derived(this.tabs.find((t) => t.id === this.tab));
  curT = $derived(this.active?.type === 'table' ? this.active : undefined);
  cur = $derived(this.active?.type === 'query' ? this.active : undefined);
  curC = $derived(this.active?.type === 'create' ? this.active : undefined);
  curD = $derived(this.active?.type === 'diagram' ? this.active : undefined);
  openNames = $derived(new Set(this.tabs.filter((t) => t.type === 'table').map((t) => t.name)));
  /** Tables with unsaved row changes in some tab. */
  dirtyNames = $derived(new Set(this.tabs.flatMap((t) => ((t.type === 'table' || t.type === 'query') && unsaved(t) ? [t.pending!.table] : []))));
  mongo = $derived(this.conn?.driver === 'mongodb'); // MongoDB speaks JSON, not SQL: same screens, different words
  graph = $derived(this.conn?.driver === 'neo4j'); // browse and Cypher only: no table forms or grid edits
  search = $derived(this.conn?.driver === 'opensearch'); // REST requests; indexes browse like tables
  http = $derived(['druid', 'clickhouse', 'trino', 'turso', 'd1', 'databricks', 'snowflake'].includes(this.conn?.driver ?? '')); // SQL over HTTP: query and browse only
  kv = $derived(this.conn?.driver === 'redis'); // keys browse like tables; commands, not SQL
  browse = $derived(this.graph || this.search || this.http || this.kv); // no table forms or grid edits
  noun = $derived(this.mongo ? 'collection' : this.graph ? 'label' : this.search ? 'index' : this.kv ? 'key' : 'table');
  prod = $derived(!!this.conn?.tags.includes('PROD'));
  dbName = $derived(this.dbs.current ?? this.conn?.database ?? null);

  #gen = 0; // bumped by open(): answers for an earlier connection are dropped
  #nextId = 1;
  #queryNo = 0;
  #switching = false;
  // Each open connection's workspace (tabs, sidebar, database / schema, lock), kept while you're on another one.
  // The core keeps the connections themselves open; App.svelte closes them (and calls forget()).
  #kept = new Map<string, ReturnType<Workspace['snapshot']>>();

  // The shown connection was disconnected: `conn` still points at it, but its state must not be kept again.
  #dropped = false;

  snapshot() {
    const { hist, objs, objErr, filter, tabs, tab, dbs, schemas, info, readOnly } = this;
    return { hist, objs, objErr, filter, tabs, tab, dbs, schemas, info, readOnly, queryNo: this.#queryNo };
  }

  // How many times each connection was opened fresh (not switched back to). The AI panel starts a new chat on each.
  #sessions = new Map<string, number>();
  session = (id: string) => this.#sessions.get(id) ?? 0;

  forget = (id: string) => {
    this.#kept.delete(id);
    if (this.conn?.id === id) this.#dropped = true;
    for (const k of this.#diagrams.keys()) if (k.startsWith(`[${JSON.stringify(id)},`)) this.#diagrams.delete(k);
  };

  // Diagrams already made, so going back to one doesn't read the whole database again. Thrown away on Refresh,
  // disconnect, and anything run here that may have changed the tables. Not reactive: an effect mustn't rerun on it.
  #diagrams = new Map<string, { shape: Layout; info?: string }>();
  /** `table` null: the whole database's. */
  diagramKey = (table: string | null) => JSON.stringify([this.conn.id, this.dbName, this.schemas.current, table]);
  diagram = (key: string) => this.#diagrams.get(key);
  keepDiagram = (key: string, d: { shape: Layout; info?: string }) => void this.#diagrams.set(key, d);
  staleDiagrams = () => this.#diagrams.clear();

  open(conn: Conn) {
    if (this.conn && !this.#dropped) this.#kept.set(this.conn.id, this.snapshot());
    this.#dropped = false;
    this.#gen++;
    const panels = { status: '', showInfo: false, pickingDb: false, dropping: null, truncating: null, findTick: 0, locking: false };
    const kept = this.#kept.get(conn.id);
    if (kept) {
      const { queryNo, ...rest } = kept;
      Object.assign(this, { conn, ...panels, ...rest });
      this.#queryNo = queryNo;
      this.#loadInfo(); // cheap, and picks up the lock state the core has
      if (!this.objs.length) this.loadObjects(); // its first load was cut off by switching away
      return;
    }
    this.#queryNo = 0;
    this.#sessions.set(conn.id, this.session(conn.id) + 1);
    Object.assign(this, {
      conn, hist: new QueryHistory(conn.id), objs: [], objErr: '', filter: '', tabs: [], tab: null,
      dbs: { current: null, all: [] }, schemas: { current: null, all: [] }, info: null, ...panels,
      readOnly: conn.tags.includes('PROD'), // the core decides; same rule until server_info says
    });
    this.#restoreQueries(conn.id);
    // one connection serves these in order: the schema list first (it's two tiny queries and the picker waits on it), then the sidebar
    // ponytail: a list we can't read (no rights, SQLite) just hides that switcher
    this.#busy('Collecting database information…', [this.#loadSchemas().then(() => this.#restoreSchema()), this.loadObjects(), this.loadDbs(), this.#loadInfo()]);
  }

  // Query tabs are kept (encrypted, per connection) as you write them, and come back the next time the connection opens.
  #queriesKey = (id: string) => `querydb.tabs.${id}`;

  /** Writes the open query tabs (an empty one isn't worth keeping). Called as tabs or their text change. */
  saveQueries() {
    if (!this.conn) return;
    const qs = this.tabs.filter((t): t is QueryTab => t.type === 'query' && !!(t.sql.trim() || t.req));
    const key = this.#queriesKey(this.conn.id);
    if (!general.autoSave || !qs.length) return void (getItem(key) !== null && removeItem(key));
    const active = qs.some((t) => t.id === this.tab) ? this.tab : qs[qs.length - 1].id;
    const value = JSON.stringify(qs.map((t) => ({ name: t.name, sql: t.sql, req: t.req, active: t.id === active }))); // a list, like the store's others
    if (getItem(key) !== value) setItem(key, value);
  }

  #restoreQueries(id: string) {
    if (!general.autoSave) return;
    try {
      const saved = JSON.parse(getItem(this.#queriesKey(id)) ?? '[]') as { name: string; sql: string; req?: string; active?: boolean }[];
      if (!saved.length) return;
      let active = 0;
      for (const [i, q] of saved.entries()) {
        if (q.active) active = i;
        this.tabs.push({ id: this.#nextId++, type: 'query', name: q.name, sql: q.sql, req: q.req, res: null, err: '', info: '', running: false });
        this.#queryNo = Math.max(this.#queryNo, +(q.name.match(/^Query (\d+)$/)?.[1] ?? 0));
      }
      this.tab = this.tabs[active].id;
    } catch {
      // unreadable: start with no tabs, as if nothing was saved
    }
  }

  /** Shows `text` in the path bar until all of `ps` settle (unless the connection changed meanwhile). */
  #busy(text: string, ps: Promise<unknown>[]) {
    const g = this.#gen;
    this.status = text;
    Promise.allSettled(ps).then(() => { if (g === this.#gen && this.status === text) this.status = ''; });
  }

  loadDbs = () => {
    const g = this.#gen;
    return api.databases().then((d) => { if (g === this.#gen) this.dbs = d; }, () => {});
  };

  /** Reopen the schema you last picked on this connection, if it's still there. */
  #restoreSchema() {
    const s = localStorage.getItem(`querydb.schema.${this.conn.id}`);
    if (s && s !== this.schemas.current && this.schemas.all.includes(s)) return this.switchTo('schema', s);
  }

  #loadSchemas() {
    const g = this.#gen;
    return api.schemas().then((d) => g === this.#gen && (this.schemas = d), () => {});
  }

  #loadInfo() {
    const g = this.#gen;
    return api.serverInfo().then((i) => { if (g === this.#gen) { this.info = i; this.readOnly = i.read_only; } }, () => {});
  }

  /** Counts `p` in `pending` until it settles; returns it unchanged. */
  track = async <T>(p: Promise<T>): Promise<T> => {
    this.pending++;
    try {
      return await p;
    } finally {
      this.pending--;
    }
  };

  loadObjects = () => this.track(this.#fetchObjects());
  #fetchObjects = async () => {
    const g = this.#gen;
    try {
      const objs = (await api.objects()).rows.map((r) => ({ name: r[0] ?? '', kind: r[1] ?? '' }));
      if (g !== this.#gen) return;
      this.objs = objs;
      this.objErr = '';
    } catch (e) {
      if (g === this.#gen) this.objErr = errMsg(e);
    }
  };

  toggleLock = () => this.track(this.#toggleLock());
  #toggleLock = async () => {
    if (this.locking) return;
    this.locking = true;
    try {
      await api.setReadOnly(!this.readOnly);
      this.readOnly = !this.readOnly;
    } catch (e) {
      this.objErr = `Could not ${this.readOnly ? 'unlock' : 'lock'}: ${errMsg(e)}`;
    } finally {
      this.locking = false;
    }
  };

  /** Switch database or schema: reconnect, close table tabs (they belong to the old one), reload the sidebar. */
  switchTo = (what: 'db' | 'schema', name: string) => this.track(this.#switchTo(what, name));
  #switchTo = async (what: 'db' | 'schema', name: string) => {
    if (name === (what === 'db' ? this.dbName : this.schemas.current) || this.#switching) return;
    this.#switching = true;
    try {
      if (what === 'db') {
        await api.useDatabase(name);
        this.dbs.current = name;
        this.#loadSchemas();
      } else {
        await api.useSchema(name);
        this.schemas.current = name;
        localStorage.setItem(`querydb.schema.${this.conn.id}`, name);
      }
      this.#loadInfo();
      for (const t of this.tabs.filter((t) => t.type === 'table' || t.type === 'diagram')) this.closeTab(t.id);
      this.objs = [];
      this.filter = '';
      await this.loadObjects();
    } catch (e) {
      this.objErr = `Could not switch to ${name}: ${errMsg(e)}`;
    } finally {
      this.#switching = false;
    }
  };

  /**
   * Single click (`keep` false): show the object in the preview tab, replacing what it showed.
   * Double click (`keep` true): same, then keep that tab, so the next single click opens a new preview.
   * An object that already has a tab just switches to it.
   */
  pick = (o: Obj, keep = false) => {
    let t = this.tabs.find((x): x is TableTab => x.type === 'table' && x.name === o.name);
    if (!t) {
      t = this.tabs.find((x): x is TableTab => x.type === 'table' && x.preview);
      if (t) {
        Object.assign(t, blank(o));
      } else {
        this.tabs.push({ id: this.#nextId++, type: 'table', preview: true, seq: 0, ...blank(o) });
        t = this.tabs[this.tabs.length - 1] as TableTab; // the stored (reactive) copy
      }
      loadTable(t);
    }
    if (keep) t.preview = false;
    this.tab = t.id;
  };

  newQuery = () => {
    this.tabs.push({ id: this.#nextId++, type: 'query', name: `Query ${++this.#queryNo}`, sql: '', res: null, err: '', info: '', running: false });
    this.tab = this.tabs[this.tabs.length - 1].id;
    this.focusTick++;
  };

  /** Opens a past query: the query tab that already holds it, else the current query tab if it's empty, else a new one. */
  reopen = (sql: string) => {
    const open = this.tabs.find((t) => t.type === 'query' && t.sql.trim() === sql.trim());
    if (open) return this.select(open.id);
    if (!(this.cur && !this.cur.sql.trim())) this.newQuery();
    if (this.cur) this.cur.sql = sql;
    this.focusTick++;
  };

  /** Runs SQL the app wrote for you (a grid edit, a dialog, a new table) and logs it in history, failed or not. */
  change = async (what: string, sql: string) => {
    const hist = this.hist; // the connection it ran on, even if you switch away meanwhile
    this.staleDiagrams();
    try {
      const p = await api.runQuery(sql, 0);
      const n = p.grid.affected;
      hist.remember(sql, true, n ? `${n} row${n === 1 ? '' : 's'} affected` : 'Done', p.ms, what); // DDL reports 0
      return p;
    } catch (err) {
      hist.remember(sql, false, errMsg(err).split('\n')[0], undefined, what);
      throw err;
    } finally {
    }
  };

  select = (id: number) => {
    this.tab = id;
    if (this.cur) this.focusTick++;
  };

  keep = (id: number) => {
    const t = this.tabs.find((t) => t.id === id);
    if (t?.type === 'table') t.preview = false;
  };

  /** Closing a tab by hand: one with unsaved changes asks first. */
  askClose = async (id: number) => {
    const t = this.tabs.find((t) => t.id === id);
    if (t && (t.type === 'table' || t.type === 'query') && unsaved(t)) {
      const ok = await ask(`${t.name} has unsaved changes (${summary(t.pending)}). Close it and discard them?`, { title: 'Unsaved changes', kind: 'warning', okLabel: 'Discard', cancelLabel: 'Keep' });
      if (!ok) return;
    }
    this.closeTab(id);
  };

  closeTab = (id: number) => {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    this.tabs.splice(i, 1);
    if (this.tab === id) this.tab = this.tabs[Math.min(i, this.tabs.length - 1)]?.id ?? null;
  };

  /** After a drop: close its tab and reload the sidebar. */
  dropped = (name: string) => {
    for (const t of this.tabs.filter((t) => t.type === 'table' && t.name === name)) this.closeTab(t.id);
    this.loadObjects();
  };

  /** After a truncate: its open tabs show the empty table. */
  truncated = (name: string) => {
    for (const t of this.tabs) if (t.type === 'table' && t.name === name) loadTable(t);
  };

  /** The columns a new table starts with: an id key and one column with the default type. */
  seedColumns = (): TableColumn[] => {
    const id = idColumn(this.conn.driver);
    return [id, this.blankColumn([id])];
  };

  /** A new column named column_N with the default type. */
  blankColumn = (taken: TableColumn[]): TableColumn =>
    ({ name: nextColumnName(taken.map((c) => c.name)), type: typesFor(this.conn.driver)[0], nullable: true, pk: false });

  /** untitled_table_N: a name no table here or in another New table tab has. */
  untitled = (): string =>
    untitledName(this.noun, [...this.objs.map((o) => o.name), ...this.tabs.flatMap((t) => (t.type === 'create' ? [t.table] : []))]);

  /** Opens a New table tab, straight on its columns. */
  /** The database diagram: its tab if open, else a new one. */
  openDiagram = () => {
    const open = this.tabs.find((t) => t.type === 'diagram');
    if (open) return this.select(open.id);
    this.tabs.push({ id: this.#nextId++, type: 'diagram', name: 'Diagram', seq: 0 });
    this.tab = this.tabs[this.tabs.length - 1].id;
  };

  newTable = () => {
    if (this.browse) return;
    this.tabs.push({ id: this.#nextId++, type: 'create', table: this.untitled(), cols: this.seedColumns(), showSql: false });
    this.tab = this.tabs[this.tabs.length - 1].id;
  };

  /** After New table: close its tab, reload the sidebar and open the table. */
  created = async (name: string, tabId?: number) => {
    if (tabId != null) this.closeTab(tabId);
    await this.loadObjects();
    this.pick(this.objs.find((o) => o.name === name) ?? { name, kind: this.noun });
  };

  /** Refresh button. A local refresh beats the progress fill's 150ms delay, so it's held for 600ms: a click you can see. */
  refresh = () => {
    this.staleDiagrams();
    this.#busy('Refreshing…', [
      this.track(new Promise((r) => setTimeout(r, 600))),
      this.loadObjects(),
      this.#loadInfo(), // picks up a version / TLS that didn't come through on open
      ...(this.curT ? [loadTable(this.curT)] : []),
      ...(this.curD ? [Promise.resolve(this.curD.seq++)] : []),
    ]);
  };
}

export const ws = new Workspace();
