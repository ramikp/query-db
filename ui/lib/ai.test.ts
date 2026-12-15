import { expect, test } from 'bun:test';
import { format, mentionedFirst, parts, systemPrompt } from './ai';
import { kept, newest, title } from './ai-chats';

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
  expect(format('use **an** `a<b**` <img src=x onerror=1>\nnow')).toBe(
    '<p>use <b>an</b> <code>a&lt;b**</code> &lt;img src=x onerror=1&gt;<br>now</p>',
  );
});

test('reply markdown becomes blocks', () => {
  expect(format('## Sales\n\n- **Orders:** `orders`\n  - nested\nAfter')).toBe(
    '<h4>Sales</h4><ul><li><b class="label">Orders</b><code>orders</code></li><li class="sub">nested</li></ul><p>After</p>',
  );
  expect(format('1. one\n2. two')).toBe('<ol><li value="1">one</li><li value="2">two</li></ol>');
  expect(format('| a | b |\n|---|:-:|\n| 1 | `x` |')).toBe(
    '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td><code>x</code></td></tr></table>',
  );
});

test('conversations: titles and order', () => {
  expect(title('  first line\nsecond')).toBe('first line');
  expect(title('x'.repeat(80))).toHaveLength(60);
  const chat = (id: string, at: number) => ({ id, at, title: id, db: '', msgs: [] });
  expect(newest([chat('a', 1), chat('b', 2)]).map((c) => c.id)).toEqual(['b', 'a']);
});

test('pinned conversations are never trimmed away', () => {
  const chat = (at: number, pinned?: boolean) => ({ id: `${at}`, at, pinned, title: '', db: '', msgs: [] });
  const all = [chat(0, true), ...Array.from({ length: 60 }, (_, i) => chat(i + 1))];
  expect(kept(all)).toHaveLength(51);
  expect(kept(all)[0].id).toBe('0');
});
