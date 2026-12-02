import { expect, test } from 'bun:test';
import { addColumnSql, beautify, createIndexSql,createTableSql, dropSql, editableTable, highlight, insertRowSql, literal, quoteHint, statementAt, suggest, updateCellSql } from './sql';

test('beautify', () => {
  expect(beautify('postgres', "select id, name from users where code = '2611-32' -- mine")).toBe(
    "SELECT\n  id,\n  name\nFROM\n  users\nWHERE\n  code = '2611-32' -- mine",
  );
  expect(beautify('mongodb', '{"find":"users"}')).toBe('{\n  "find": "users"\n}');
  expect(() => beautify('mongodb', '{nope')).toThrow();
});

test('highlight', () => {
  expect(highlight("SELECT COUNT(id) FROM t WHERE a = 'x<y' AND n > 5 -- hi")).toBe(
    '<span class="kw">SELECT</span> <span class="fn">COUNT</span>(id) <span class="kw">FROM</span> t ' +
      '<span class="kw">WHERE</span> a = <span class="str">\'x&lt;y\'</span> <span class="kw">AND</span> n &gt; ' +
      '<span class="num">5</span> <span class="com">-- hi</span>',
  );
  expect(highlight('IN (1)')).toBe('<span class="kw">IN</span> (<span class="num">1</span>)');
});

test('statementAt', () => {
  const s = "select 1;\nselect ';' as x;\n\n";
  expect(statementAt(s, 3)).toBe('select 1;');
  expect(statementAt(s, 12)).toBe("select ';' as x;");
  expect(statementAt(s, s.length)).toBe("select ';' as x;"); // blank tail → the one before
  expect(statementAt('select 1', 0)).toBe('select 1');
});

test('addColumnSql quotes per driver', () => {
  expect(addColumnSql('postgres', 'users', { name: 'plan', type: 'varchar(20)', nullable: false, dflt: "'free'" }))
    .toBe(`ALTER TABLE "users" ADD COLUMN "plan" varchar(20) NOT NULL DEFAULT 'free';`);
  expect(addColumnSql('mysql', 'we`ird', { name: 'n', type: 'int', nullable: true, dflt: '' }))
    .toBe('ALTER TABLE `we``ird` ADD COLUMN `n` int;');
});

test('dropSql', () => {
  expect(dropSql('postgres', 'table', 'users')).toBe('DROP TABLE "users";');
  expect(dropSql('mysql', 'view', 'v')).toBe('DROP VIEW `v`;');
  expect(dropSql('mongodb', 'collection', 'logs')).toBe('{"drop":"logs"}');
});

test('createTableSql', () => {
  expect(createTableSql('postgres', 'plans', [
    { name: 'id', type: 'bigserial', nullable: false, pk: true },
    { name: 'name', type: 'text', nullable: false, pk: false },
    { name: 'note', type: 'text', nullable: true, pk: false },
    { name: ' ', type: 'text', nullable: true, pk: false },
  ])).toBe('CREATE TABLE "plans" (\n  "id" bigserial PRIMARY KEY,\n  "name" text NOT NULL,\n  "note" text\n);');
  expect(createTableSql('mysql', 'm', [
    { name: 'a', type: 'int', nullable: false, pk: true },
    { name: 'b', type: 'int', nullable: false, pk: true },
  ])).toBe('CREATE TABLE `m` (\n  `a` int,\n  `b` int,\n  PRIMARY KEY (`a`, `b`)\n);');
  expect(createTableSql('mongodb', 'logs', [])).toBe('{"create":"logs"}');
});

test('literal escapes per driver', () => {
  expect(literal('postgres', "it's \\ ok")).toBe("'it''s \\ ok'");
  expect(literal('mysql', "it's \\ ok")).toBe("'it''s \\\\ ok'");
});

test('createIndexSql', () => {
  expect(createIndexSql('postgres', 'users', 'ix_users_email', ['email'], true)).toBe('CREATE UNIQUE INDEX "ix_users_email" ON "users" ("email");');
  expect(createIndexSql('sqlite', 't', 'ix', ['a', 'b'], false)).toBe('CREATE INDEX "ix" ON "t" ("a", "b");');
  expect(createIndexSql('mongodb', 'users', 'ix', ['email'], true)).toBe('{"createIndexes":"users","indexes":[{"key":{"email":1},"name":"ix","unique":true}]}');
});

test('insertRowSql', () => {
  expect(insertRowSql('postgres', 'users', [['name', "O'Neil"], ['age', '42']])).toBe(`INSERT INTO "users" ("name", "age") VALUES ('O''Neil', '42');`);
  expect(insertRowSql('sqlite', 't', [])).toBe('INSERT INTO "t" DEFAULT VALUES;');
  expect(insertRowSql('mysql', 't', [])).toBe('INSERT INTO `t` () VALUES ();');
  expect(insertRowSql('mongodb', 'u', [['n', '42'], ['s', 'hi']])).toBe('{"insert":"u","documents":[{"n":42,"s":"hi"}]}');
});

test('suggest', () => {
  const tables = ['users', 'orders'];
  const cols = { users: ['id', 'email'] };
  const at = (s: string) => suggest(s, s.length, tables, cols).items.map((i) => i.text);
  expect(at('select * from us')).toEqual(['users', 'using']);
  expect(at('SEL')).toEqual(['SELECT']);
  expect(at('select em')).toEqual(['email']);
  expect(at('select users.')).toEqual(['id', 'email']);
  expect(at('select')).toEqual([]); // a finished keyword: Enter stays a newline
  expect(at("where a = 'us")).toEqual([]);
  expect(at('-- us')).toEqual([]);
  expect(at("where a = 'x' and us")).toEqual(['users', 'using']);
});

test('quoteHint', () => {
  const err = 'error returned from database: column "2611-32" does not exist';
  expect(quoteHint('select * from t where a = "2611-32"', err)).toBe("\nHint: for a text value, use single quotes: '2611-32'");
  expect(quoteHint('select nope from t', 'column "nope" does not exist')).toBe(''); // not written in double quotes
});

test('updateCellSql', () => {
  expect(updateCellSql('postgres', 'users', 'name', "O'Hara", [['id', '5']])).toBe(`UPDATE "users" SET "name" = 'O''Hara' WHERE "id" = '5';`);
  expect(updateCellSql('mysql', 't', 'c', null, [['a', '1'], ['b', 'x']])).toBe("UPDATE `t` SET `c` = NULL WHERE `a` = '1' AND `b` = 'x';");
});

test('editableTable', () => {
  expect(editableTable('postgres', '-- all\nSELECT * FROM Users WHERE id > 1 ORDER BY id LIMIT 5;')).toBe('users');
  expect(editableTable('sqlite', 'select id, "Name" from "My Table"')).toBe('My Table');
  for (const s of [
    'select name as id from t', 'select count(*) from t', 'select * from a, b', 'select * from a join b on 1',
    'select * from public.t', 'select * from t where 1 union select * from u', 'select * from t where 1; delete from t', 'update t set a = 1',
  ]) expect(editableTable('postgres', s)).toBeNull();
  expect(editableTable('mysql', 'select "name" from t')).toBeNull(); // a string in MySQL
});
