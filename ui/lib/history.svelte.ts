// Query history and saved queries, per connection, kept on this Mac (localStorage). Newest first.
export type Hist = { sql: string; at: number; ok: boolean; info: string; ms?: number }; // at: unix seconds; ms: run time (absent on failures and older entries)

const load = (key: string): Hist[] => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '[]');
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

  remember(sql: string, ok: boolean, info: string, ms?: number) {
    const h = this.history.filter((x) => x.sql !== sql); // a re-run moves to the top
    this.history = [{ sql, at: now(), ok, info, ms }, ...h].slice(0, 100); // ponytail: last 100 only
    localStorage.setItem(this.#hkey, JSON.stringify(this.history));
  }

  isSaved(sql: string) {
    return this.saved.some((x) => x.sql === sql);
  }

  toggleSave(h: Hist) {
    this.saved = this.isSaved(h.sql) ? this.saved.filter((x) => x.sql !== h.sql) : [{ ...h, at: now() }, ...this.saved];
    localStorage.setItem(this.#skey, JSON.stringify(this.saved));
  }

  clear() {
    this.history = [];
    localStorage.removeItem(this.#hkey);
  }
}
