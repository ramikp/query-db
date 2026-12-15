import { expect, test } from 'bun:test';
import { format, mentionedFirst, parts, systemPrompt } from './ai';
import { newest, title } from './ai-chats';

test('mentioned tables come first', () => {
  expect(mentionedFirst(['audit', 'orders', 'users'], 'how many orders per user?')).toEqual(['orders', 'users', 'audit']);
});

test('prompt carries schema and dialect', () => {
  const p = systemPrompt('postgres', ['users', 'orders'], [{ name: 'users', columns: ['id int PK'], indexes: ['users_pkey (id)'] }]);
  expect(p).toContain('PostgreSQL SQL');
  expect(p).toContain('Tables: users, orders');
  expect(p).toContain('users(id int PK)\n  indexes: users_pkey (id)');
});

test('reply splits into text and code', () => {
  expect(parts('<think>hm</think>Try:\n```sql\nSELECT 1;\n```\nDone.')).toEqual([
    { code: false, text: 'Try:' },
    { code: true, text: 'SELECT 1;' },
    { code: false, text: 'Done.' },
  ]);
});

test('reply text is escaped before formatting', () => {
  expect(format('## Fix\n- use **an** `a<b**` <img src=x onerror=1>')).toBe(
    '<b>Fix</b>\n• use <b>an</b> <code>a&lt;b**</code> &lt;img src=x onerror=1&gt;',
  );
});

test('conversations: titles and order', () => {
  expect(title('  first line\nsecond')).toBe('first line');
  expect(title('x'.repeat(80))).toHaveLength(60);
  const chat = (id: string, at: number) => ({ id, at, title: id, db: '', msgs: [] });
  expect(newest([chat('a', 1), chat('b', 2)]).map((c) => c.id)).toEqual(['b', 'a']);
});
