import { beforeEach, expect, test } from 'bun:test';
import { flushed, getItem, initStore, merge, resetStore, setItem, storeError, type Backend } from './store';

beforeEach(resetStore);

/** localStorage as the store uses it: keys are its own properties. */
const storage = (entries: Record<string, string>) => {
  const s = { ...entries } as Record<string, string>;
  Object.defineProperties(s, {
    getItem: { value: (k: string) => s[k] ?? null },
    removeItem: { value: (k: string) => delete s[k] },
  });
  return s as unknown as Storage & Record<string, string>;
};
const fake = (rows: Record<string, string>, over: Partial<Backend> = {}): Backend => ({
  storeAll: async () => ({ ...rows }),
  storeSet: async (k, v) => void (rows[k] = v),
  storeRemove: async (k) => void delete rows[k],
  ...over,
});

test('old data moves in, preferences stay', async () => {
  const rows: Record<string, string> = {};
  const old = storage({ 'querydb.history.c1': '[{"sql":"a","at":1}]', 'querydb.history': 'open', 'querydb.ai.model': 'm' });
  await initStore(fake(rows), old);
  expect(getItem('querydb.history.c1')).toBe(rows['querydb.history.c1']);
  expect(Object.keys(old)).toEqual(['querydb.history', 'querydb.ai.model']);
});

test('old data is kept when it cannot be written', async () => {
  const old = storage({ 'querydb.saved.c1': '[]' });
  await initStore(fake({}, { storeSet: async () => Promise.reject(new Error('disk full')) }), old);
  expect(Object.keys(old)).toEqual(['querydb.saved.c1']);
  expect(storeError()).toContain('disk full');
});

test('a file that cannot be read is never written over', async () => {
  const rows = { 'querydb.history.c1': 'sealed' };
  await initStore(fake(rows, { storeAll: async () => Promise.reject(new Error('locked')) }), storage({}));
  setItem('querydb.history.c1', '[]');
  await flushed();
  expect(rows['querydb.history.c1']).toBe('sealed');
  expect(storeError()).toContain('locked');
});

test('merge keeps both lists, newest first', () => {
  expect(merge('[{"id":"a","at":1}]', '[{"id":"a","at":9},{"id":"b","at":2}]')).toBe('[{"id":"b","at":2},{"id":"a","at":1}]');
});
