// Query history and saved queries, per connection, kept encrypted on this computer (store.ts). Newest first.
// History holds SQL you ran in a query tab and SQL the app ran for you (grid edits, add row / column / index, new table, drop...).
export type Hist = { sql: string; at: number; ok: boolean; info: string; ms?: number; what?: string }; // at: unix seconds; ms: run time (absent on failures and older entries); what: the change, e.g. "Edited row"

import { getItem, removeItem, setItem } from './store';

const load = (key: string): Hist[] => {
  try {
    return JSON.parse(getItem(key) ?? '[]');
  } catch {
    return [];
  }
};
const now = () => Math.floor(Date.now() / 1000);

export class QueryHistory {
  #hkey: string;
  #skey: string;
  history = $state<Hist[]>([]);
  saved = $state<Hist[]>([]);

  constructor(connId: string) {
    this.#hkey = `querydb.history.${connId}`;
    this.#skey = `querydb.saved.${connId}`;
    this.history = load(this.#hkey);
    this.saved = load(this.#skey);
  }

  /** `what` marks a change the app made for you, e.g. "Edited row". */
  remember(sql: string, ok: boolean, info: string, ms?: number, what?: string) {
    const h = this.history.filter((x) => x.sql !== sql); // a re-run moves to the top
    this.history = [{ sql, at: now(), ok, info, ms, what }, ...h].slice(0, 100); // ponytail: last 100 only
    setItem(this.#hkey, JSON.stringify(this.history));
  }

  isSaved(sql: string) {
    return this.saved.some((x) => x.sql === sql);
  }

  toggleSave(h: Hist) {
    this.saved = this.isSaved(h.sql) ? this.saved.filter((x) => x.sql !== h.sql) : [{ ...h, at: now() }, ...this.saved];
    setItem(this.#skey, JSON.stringify(this.saved));
  }

  clear() {
    this.history = [];
    removeItem(this.#hkey);
  }
}
