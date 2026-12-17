// Query history, saved queries and AI conversations. They live encrypted in SQLite (core/src/store.rs); this is
// a copy in memory, read once, so the rest of the app can read it without waiting. Writes go through to the file.
import { api, errMsg } from './api';

export type Backend = Pick<typeof api, 'storeAll' | 'storeSet' | 'storeRemove'>;
/** What used to be in localStorage, and moves to the file. */
const OLD = /^querydb\.(history|saved|ai\.chats)\./;

let cache = new Map<string, string>();
let backend: Backend = api;
let ready: Promise<void> | undefined;
let loaded = false;
let problem = '';
let queue: Promise<unknown> = Promise.resolve(); // writes land in the order they were made

/** Why nothing is being saved, or ''. */
export const storeError = () => problem;

/**
 * Reads the file and moves in anything still in localStorage. Never throws: if the file can't be read, nothing is
 * written to it until a restart, so what's there can't be overwritten by the empty lists shown meanwhile.
 */
export const initStore = (from: Backend = api, old: Storage = localStorage): Promise<void> =>
  (ready ??= (async () => {
    backend = from;
    try {
      cache = new Map(Object.entries((await from.storeAll()) ?? {}));
      loaded = true;
      for (const key of Object.keys(old).filter((k) => OLD.test(k))) {
        const value = merge(cache.get(key), old.getItem(key)!);
        await from.storeSet(key, value);
        cache.set(key, value);
        old.removeItem(key); // only once it's safely written
      }
    } catch (e) {
      problem = `History and chats aren't being saved. ${errMsg(e)}`;
    }
  })());

/** Two saved lists as one, newest first: the installed app and `tauri dev` share the file but not localStorage. */
export function merge(kept: string | undefined, older: string): string {
  if (!kept) return older;
  type Item = { id?: string; sql?: string; at: number };
  const a: Item[] = JSON.parse(kept);
  const have = new Set(a.map((x) => x.id ?? x.sql));
  const b = (JSON.parse(older) as Item[]).filter((x) => !have.has(x.id ?? x.sql));
  return JSON.stringify([...a, ...b].sort((x, y) => y.at - x.at));
}

function send(write: () => Promise<void>) {
  queue = queue.then(write).then(
    () => (problem = loaded ? '' : problem),
    (e) => (problem = `The last change wasn't saved. ${errMsg(e)}`),
  );
}

export const getItem = (key: string): string | null => cache.get(key) ?? null;

export function setItem(key: string, value: string) {
  cache.set(key, value);
  if (loaded) send(() => backend.storeSet(key, value));
}

export function removeItem(key: string) {
  cache.delete(key);
  globalThis.localStorage?.removeItem(key); // a copy not yet moved in must not come back
  send(() => backend.storeRemove(key, false));
}

export function removePrefix(prefix: string) {
  for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k);
  for (const k of Object.keys(globalThis.localStorage ?? {})) if (k.startsWith(prefix)) localStorage.removeItem(k);
  send(() => backend.storeRemove(prefix, true));
}

/** Resolves once every write so far has been tried. */
export const flushed = () => queue;

/** Tests only: back to the unread state. */
export function resetStore() {
  cache = new Map();
  ready = undefined;
  loaded = false;
  problem = '';
}
