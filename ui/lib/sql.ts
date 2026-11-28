// Tiny SQL highlighter for the editor overlay: keywords, functions, strings, numbers, comments.
// ponytail: regex, not a parser — good enough for colouring; dollar-quoted and nested strings may colour oddly.
const KW = new Set(
  ('select from where join left right inner outer full cross on and or not in is null as group by order having limit offset ' +
    'insert into values update set delete create table view index drop alter add column primary key foreign references ' +
    'distinct union all case when then else end asc desc like ilike between exists with returning default true false explain analyze natural using')
    .split(' '),
);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** HTML for `src` with <span class="kw|fn|str|num|com"> around tokens. */
export function highlight(src: string): string {
  return src.replace(
    /(--[^\n]*)|('(?:[^']|'')*'?|"(?:[^"\\]|\\.)*"?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)(\s*\()?|[&<>]/g,
    (m, com, str, num, word, paren) => {
      if (com) return `<span class="com">${esc(com)}</span>`;
      if (str) return `<span class="str">${esc(str)}</span>`;
      if (num) return `<span class="num">${num}</span>`;
      if (word) {
        const cls = KW.has(word.toLowerCase()) ? 'kw' : paren ? 'fn' : '';
        return (cls ? `<span class="${cls}">${word}</span>` : word) + (paren ?? '');
      }
      return esc(m);
    },
  );
}

/** The statement around `pos` (split on `;` outside strings and comments), trimmed. In trailing blank space after
 * a `;`, that's the statement before it. */
export function statementAt(src: string, pos: number): string {
  const cuts = [0];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const skipTo = (j: number, len = 0) => (i = j < 0 ? src.length : j + len);
    if (c === "'" || c === '"' || c === '`') skipTo(src.indexOf(c, i + 1));
    else if (c === '-' && src[i + 1] === '-') skipTo(src.indexOf('\n', i));
    else if (c === '/' && src[i + 1] === '*') skipTo(src.indexOf('*/', i + 2), 1);
    else if (c === ';') cuts.push(i + 1);
  }
  cuts.push(src.length);
  let k = cuts.findIndex((a, j) => j < cuts.length - 1 && pos >= a && pos < cuts[j + 1]);
  if (k < 0) k = cuts.length - 2;
  while (k > 0 && !src.slice(cuts[k], cuts[k + 1]).trim()) k--;
  return src.slice(cuts[k], cuts[k + 1]).trim();
}

/** A quoted identifier: `name` for MySQL, "name" for the rest; embedded quotes are doubled. */
export const quoteIdent = (driver: string, name: string): string =>
  driver === 'mysql' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`;

export interface NewColumn { name: string; type: string; nullable: boolean; dflt: string }

/** ALTER TABLE … ADD COLUMN …. `type` and `dflt` are SQL as typed (e.g. varchar(255), now(), 'pro'). */
export function addColumnSql(driver: string, table: string, c: NewColumn): string {
  const q = (s: string) => quoteIdent(driver, s);
  return `ALTER TABLE ${q(table)} ADD COLUMN ${q(c.name.trim())} ${c.type.trim()}` +
    (c.nullable ? '' : ' NOT NULL') + (c.dflt.trim() ? ` DEFAULT ${c.dflt.trim()}` : '') + ';';
}

/** What removes a table, view or collection: DROP TABLE/VIEW for SQL, a `drop` command (JSON) for MongoDB. */
export const dropSql = (driver: string, kind: string, name: string): string =>
  driver === 'mongodb' ? JSON.stringify({ drop: name }) : `DROP ${kind === 'view' ? 'VIEW' : 'TABLE'} ${quoteIdent(driver, name)};`;

/** Type suggestions per driver (any type the database accepts can still be typed). */
export const COLUMN_TYPES: Record<string, string[]> = {
  postgres: ['text', 'varchar(255)', 'integer', 'bigint', 'bigserial', 'boolean', 'numeric(10,2)', 'timestamptz', 'date', 'uuid', 'jsonb'],
  mysql: ['varchar(255)', 'text', 'int', 'bigint', 'tinyint(1)', 'decimal(10,2)', 'datetime', 'date', 'json'],
  sqlite: ['TEXT', 'INTEGER', 'REAL', 'NUMERIC', 'BLOB'],
};

export const typesFor = (driver: string): string[] => COLUMN_TYPES[driver] ?? COLUMN_TYPES.postgres;

/** The usual auto-numbered primary key for a new table. */
export const ID_COLUMN: Record<string, string> = { postgres: 'bigserial', mysql: 'bigint AUTO_INCREMENT', sqlite: 'INTEGER' };

export interface TableColumn { name: string; type: string; nullable: boolean; pk: boolean }

/** CREATE TABLE for SQL databases; a `create` command (JSON) for MongoDB, which has no columns. */
export function createTableSql(driver: string, table: string, cols: TableColumn[]): string {
  if (driver === 'mongodb') return JSON.stringify({ create: table.trim() });
  const q = (s: string) => quoteIdent(driver, s.trim());
  const used = cols.filter((c) => c.name.trim());
  const pks = used.filter((c) => c.pk);
  const lines = used.map((c) => `  ${q(c.name)} ${c.type.trim()}${pks.length === 1 && c.pk ? ' PRIMARY KEY' : c.nullable || c.pk ? '' : ' NOT NULL'}`);
  if (pks.length > 1) lines.push(`  PRIMARY KEY (${pks.map((c) => q(c.name)).join(', ')})`);
  return `CREATE TABLE ${q(table)} (\n${lines.join(',\n')}\n);`;
}

/** A string literal. Quotes are doubled; MySQL also treats backslash as an escape, so it's doubled there too. */
export const literal = (driver: string, v: string): string =>
  `'${(driver === 'mysql' ? v.replace(/\\/g, '\\\\') : v).replace(/'/g, "''")}'`;

/** CREATE [UNIQUE] INDEX for SQL; a `createIndexes` command (JSON) for MongoDB. */
export function createIndexSql(driver: string, table: string, name: string, cols: string[], unique: boolean): string {
  if (driver === 'mongodb')
    return JSON.stringify({ createIndexes: table, indexes: [{ key: Object.fromEntries(cols.map((c) => [c, 1])), name: name.trim(), ...(unique ? { unique: true } : {}) }] });
  const q = (s: string) => quoteIdent(driver, s);
  return `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${q(name.trim())} ON ${q(table)} (${cols.map(q).join(', ')});`;
}

/**
 * INSERT one row. Values go in as text literals and the database converts them to the column type;
 * columns left out get their default. MongoDB: an `insert` command, with values that parse as JSON (numbers, true, {…}) kept typed.
 */
export function insertRowSql(driver: string, table: string, values: [string, string][]): string {
  if (driver === 'mongodb') {
    const typed = (v: string) => { try { return JSON.parse(v); } catch { return v; } };
    return JSON.stringify({ insert: table, documents: [Object.fromEntries(values.map(([k, v]) => [k, typed(v)]))] });
  }
  const q = (s: string) => quoteIdent(driver, s);
  if (!values.length) return driver === 'mysql' ? `INSERT INTO ${q(table)} () VALUES ();` : `INSERT INTO ${q(table)} DEFAULT VALUES;`;
  return `INSERT INTO ${q(table)} (${values.map(([k]) => q(k)).join(', ')}) VALUES (${values.map(([, v]) => literal(driver, v)).join(', ')});`;
}
