import { expect, test } from 'bun:test';
import { columnsByTable, foreignKeysSql, layout, layoutAll, toSvg, type Col, type Fk, graphShape, relationshipsCypher } from './diagram';

const col = (name: string, pk = false): Col => ({ name, type: 'int', pk, fk: false });

test('foreignKeysSql', () => {
  expect(foreignKeysSql('mysql', "o'x")).toContain("table_name = 'o''x' OR referenced_table_name = 'o''x'");
  expect(foreignKeysSql('sqlite', 't')).toContain('pragma_foreign_key_list');
  expect(foreignKeysSql('postgres', 't')).toContain("fcl.relname = 't'");
  expect(foreignKeysSql('mongodb', 't')).toBeNull();
});

test('layout: referenced tables left, referencing tables right', () => {
  const fks: Fk[] = [
    ['orders', 'user_id', 'users', 'id'],
    ['items', 'order_id', 'orders', 'id'],
  ];
  const l = layout('orders', fks, { orders: [col('id', true), col('user_id')], users: [col('id', true)], items: [col('id', true), col('order_id')] });
  const [users, orders, items] = ['users', 'orders', 'items'].map((n) => l.boxes.find((b) => b.name === n)!);
  expect(users.x).toBeLessThan(orders.x);
  expect(items.x).toBeGreaterThan(orders.x);
  expect(orders.main).toBe(true);
  expect(l.links).toHaveLength(2);
  expect(l.w).toBeGreaterThan(items.x);
});

test('layout: a table alone, and a key to itself', () => {
  const l = layout('emp', [['emp', 'boss_id', 'emp', 'id']], { emp: [col('id', true), col('boss_id')] });
  expect(l.boxes).toHaveLength(1);
  expect(l.links).toHaveLength(1);
});

test('layoutAll: referenced tables to the left, loners last', () => {
  const l = layoutAll(
    [['orders', 'user_id', 'users', 'id'], ['items', 'order_id', 'orders', 'id']],
    { users: [col('id', true)], orders: [col('id', true), col('user_id')], items: [col('id', true), col('order_id')], logs: [col('id', true)] },
  );
  const x = (n: string) => l.boxes.find((b) => b.name === n)!.x;
  expect(x('users')).toBeLessThan(x('orders'));
  expect(x('orders')).toBeLessThan(x('items'));
  expect(x('logs')).toBeGreaterThan(x('items'));
  expect(l.links.map((k) => k.from)).toEqual(['orders', 'items']);
});

test('layoutAll: a cycle of keys still ends', () => {
  const l = layoutAll([['a', 'b_id', 'b', 'id'], ['b', 'a_id', 'a', 'id']], { a: [col('id', true), col('b_id')], b: [col('id', true), col('a_id')] });
  expect(l.boxes).toHaveLength(2);
  expect(l.links).toHaveLength(2);
});

test('columnsByTable', () => {
  const g = { columns: [], affected: 0, rows: [['t', 'id', 'int', 'PRI'], ['t', 'u', 'int', ''], ['v', 'x', 'text', null]] };
  const c = columnsByTable(g, [['t', 'u', 'v', 'x']]);
  expect(c.t.map((k) => [k.name, k.pk, k.fk])).toEqual([['id', true, false], ['u', false, true]]);
  expect(Object.keys(c)).toEqual(['t', 'v']);
});

test('toSvg', () => {
  const l = layout('a<b', [], { 'a<b': [col('id', true)] });
  const p = { bg: '#f', surface: '#f', head: '#e', mainHead: '#d', border: '#c', soft: '#c', text: '#0', muted: '#6', accent: '#00f', line: '#9', pk: '#c70' };
  const svg = toSvg(l, p);
  expect(svg.startsWith('<svg')).toBe(true);
  expect(svg).toContain('a&lt;b');
  expect(svg).toContain('>PK<');
});

test('neo4j diagram: relationships become rows and links', () => {
  expect(relationshipsCypher([])).toBeNull();
  expect(relationshipsCypher(["it's`x"])).toContain("[:`it's``x`]");
  expect(relationshipsCypher(["it's`x"])).toContain("'it\\'s`x' AS rel");
  const rels = { columns: ['to_label', 'from_label', 'rel'], rows: [['Company', 'Person', 'WORKS_AT'], ['Person', 'Person', 'KNOWS'], ['Gone', 'Person', 'X']], affected: 0 };
  const { fks, cols } = graphShape(rels, { Person: { columns: [], rows: [['name', 'String', 'NO', null, '']], affected: 0 }, Company: null });
  expect(fks).toEqual([['Person', '[:KNOWS]', 'Person', null], ['Person', '[:WORKS_AT]', 'Company', null]]);
  expect(cols.Person.map((c) => c.name)).toEqual(['name', '[:KNOWS]', '[:WORKS_AT]']);
  expect(cols.Person[2].type).toBe('Company');
  expect(layoutAll(fks, cols).links.length).toBe(2);
  expect(layout('Person', fks, cols).links.length).toBe(2);
});
