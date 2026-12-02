// Workspace state, shared by the Workspace page and its components (they import `ws` and read / change it directly).
// One workspace is open at a time: the page calls ws.open(conn) when it mounts.
import { api, errMsg, type Conn, type Grid as G } from './api';
import { QueryHistory } from './history.svelte';

export const LIMIT = 200; // rows per page when browsing a table
export const RO = 'Read-only: unlock in the header to change';

export type Obj = { name: string; kind: string };
export type View = 'data' | 'structure' | 'indexes';
export type Choice = { current: string | null; all: string[] }; // databases or schemas: current + all
/** One open table (or view / collection): each tab keeps its own view, loaded rows and selection. */
export interface TableTab {
  id: number; type: 'table'; name: string; kind: string;
  preview: boolean; // single-click tab: the next single click reuses it; double-click keeps it
  view: View; more: boolean; loadingMore: boolean; // more: rows left to load as you scroll
  res: G | null; total: string | null; err: string; info: string;
  types: Record<string, string> | null; seq: number;
}
export interface QueryTab { id: number; type: 'query'; name: string; sql: string; res: G | null; err: string; info: string; running: boolean; run?: string; edit?: { table: string; at: string } } // edit: where the result's cells can be changed
export type Tab = TableTab | QueryTab;

export const fmt = (n: string | number | null | undefined) => (n == null || n === '' || isNaN(+n) ? (n ?? '?') : (+n).toLocaleString());
const rowsInfo = (n: number, total: string | null, ms: number) => `${n && total && +total > n ? `${fmt(n)} of ` : ''}${fmt(total ?? n)} rows · ${ms} ms`;

export const loadTable = (t: TableTab) => ws.track(fetchTable(t));
async function fetchTable(t: TableTab) {
  const s = ++t.seq, name = t.name; // drops responses that arrive after a newer request for this tab
  t.info = 'Loading…';
  try {
    if (t.view !== 'data') {
      const grid = await (t.view === 'structure' ? api.structure(name) : api.indexes(name));
      if (s !== t.seq) return;
      t.res = grid;
      t.info = '';
    } else {
      // Column types come from the structure, once per tab.
      const [p, st] = await Promise.all([api.tableData(name, LIMIT, 0), t.types ? null : api.structure(name).catch(() => null)]);
      if (s !== t.seq) return;
      if (st) t.types = Object.fromEntries(st.rows.map((r) => [r[0] ?? '', r[1] ?? '']));
      t.res = p.grid;
      t.total = p.total;
      t.more = p.grid.rows.length === LIMIT;
      t.info = rowsInfo(p.grid.rows.length, p.total, p.ms);
    }
    t.err = '';
  } catch (e) {
    if (s !== t.seq) return;
    t.err = errMsg(e);
    t.info = '';
  }
}

/** Infinite scroll: the next LIMIT rows, appended. Dropped if the tab reloaded meanwhile. */
export const loadMore = (t: TableTab) => ws.track(fetchMore(t));
async function fetchMore(t: TableTab) {
  if (!t.more || t.loadingMore || !t.res || t.view !== 'data') return;
  const s = t.seq, grid = t.res;
  t.loadingMore = true;
  try {
    const p = await api.tableData(t.name, LIMIT, grid.rows.length);
    if (s !== t.seq) return;
    grid.rows.push(...p.grid.rows);
    t.more = p.grid.rows.length === LIMIT;
    t.info = rowsInfo(grid.rows.length, t.total, p.ms);
  } catch (e) {
    if (s === t.seq) t.info = `Could not load more rows: ${errMsg(e)}`;
  } finally {
    t.loadingMore = false;
  }
}

/** A table tab's fields for showing `o` afresh. */
const blank = (o: Obj) => ({ name: o.name, kind: o.kind, view: 'data' as View, more: false, loadingMore: false, res: null, total: null, err: '', info: '', types: null });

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
  creating = $state(false); // New table
  dropping = $state<Obj | null>(null);
  // Focus requests: the editor / find box focus themselves when these change.
  pending = $state(0); // requests in flight: the progress line under the tabs shows while > 0
  status = $state(''); // shown in the path bar instead of the path while opening / refreshing
  focusTick = $state(0);
  findTick = $state(0);

  active = $derived(this.tabs.find((t) => t.id === this.tab));
  curT = $derived(this.active?.type === 'table' ? this.active : undefined);
  cur = $derived(this.active?.type === 'query' ? this.active : undefined);
  openNames = $derived(new Set(this.tabs.filter((t) => t.type === 'table').map((t) => t.name)));
  mongo = $derived(this.conn?.driver === 'mongodb'); // MongoDB speaks JSON, not SQL: same screens, different words
  noun = $derived(this.mongo ? 'collection' : 'table');
  prod = $derived(!!this.conn?.tags.includes('PROD'));
  dbName = $derived(this.dbs.current ?? this.conn?.database ?? null);

  #gen = 0; // bumped by open(): answers for an earlier connection are dropped
  #nextId = 1;
  #queryNo = 0;
  #switching = false;
  // Each open connection's workspace (tabs, sidebar, database / schema, lock), kept while you're on another one.
  // The core keeps the connections themselves open; App.svelte closes them (and calls forget()).
  #kept = new Map<string, ReturnType<Workspace['snapshot']>>();

  snapshot() {
    const { hist, objs, objErr, filter, tabs, tab, dbs, schemas, info, readOnly } = this;
    return { hist, objs, objErr, filter, tabs, tab, dbs, schemas, info, readOnly, queryNo: this.#queryNo };
  }

  forget = (id: string) => this.#kept.delete(id);

  open(conn: Conn) {
    if (this.conn) this.#kept.set(this.conn.id, this.snapshot());
    this.#gen++;
    const panels = { status: '', showInfo: false, pickingDb: false, creating: false, dropping: null, findTick: 0, locking: false };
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
    Object.assign(this, {
      conn, hist: new QueryHistory(conn.id), objs: [], objErr: '', filter: '', tabs: [], tab: null,
      dbs: { current: null, all: [] }, schemas: { current: null, all: [] }, info: null, ...panels,
      readOnly: conn.tags.includes('PROD'), // the core decides; same rule until server_info says
    });
    // first: one connection serves these in order, and the sidebar matters most
    // ponytail: a list we can't read (no rights, SQLite) just hides that switcher
    this.#busy('Collecting database information…', [this.loadObjects(), this.loadDbs(), this.#loadSchemas().then(() => this.#restoreSchema()), this.#loadInfo()]);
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
      for (const t of this.tabs.filter((t) => t.type === 'table')) this.closeTab(t.id);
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

  /** Opens a past query: in the current query tab if it's empty, otherwise in a new one. */
  reopen = (sql: string) => {
    if (!(this.cur && !this.cur.sql.trim())) this.newQuery();
    if (this.cur) this.cur.sql = sql;
    this.focusTick++;
  };

  select = (id: number) => {
    this.tab = id;
    if (this.cur) this.focusTick++;
  };

  keep = (id: number) => {
    const t = this.tabs.find((t) => t.id === id);
    if (t?.type === 'table') t.preview = false;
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

  /** After New table: reload the sidebar and open it. */
  created = async (name: string) => {
    await this.loadObjects();
    this.pick(this.objs.find((o) => o.name === name) ?? { name, kind: this.noun });
  };

  /** Refresh button. A local refresh beats the progress fill's 150ms delay, so it's held for 600ms: a click you can see. */
  refresh = () => {
    this.#busy('Refreshing…', [
      this.track(new Promise((r) => setTimeout(r, 600))),
      this.loadObjects(),
      this.#loadInfo(), // picks up a version / TLS that didn't come through on open
      ...(this.curT ? [loadTable(this.curT)] : []),
    ]);
  };
}

export const ws = new Workspace();
