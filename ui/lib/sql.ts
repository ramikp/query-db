import { format } from 'sql-formatter';

/** The query laid out for reading: SQL one clause per line with upper-case keywords, MongoDB's JSON indented.
 * Throws on text it can't parse, so a query is never half-rewritten. */
export function beautify(driver: string, src: string, indent = { size: 2, tabs: false }): string {
  if (driver === 'mongodb') return JSON.stringify(JSON.parse(src), null, indent.tabs ? '\t' : indent.size);
  if (driver === 'neo4j' || driver === 'opensearch' || driver === 'redis') return src; // the formatter would mangle Cypher
  const language = driver === 'postgres' ? 'postgresql' : driver === 'mysql' ? 'mysql' : driver === 'duckdb' ? 'duckdb' : driver === 'mssql' ? 'transactsql' : driver === 'oracle' ? 'plsql' : driver === 'db2' ? 'db2' : driver === 'hana' || driver === 'firebird' ? 'sql' : 'sqlite';
  return format(src, { language, keywordCase: 'upper', tabWidth: indent.size, useTabs: indent.tabs });
}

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
  driver === 'mssql' ? `[${name.replace(/]/g, ']]')}]` : driver === 'mysql' || driver === 'databricks' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`;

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

/** What empties a table or collection: TRUNCATE for most SQL, DELETE FROM where there is none, a `delete` command (JSON) for MongoDB. */
export const truncateSql = (driver: string, name: string): string =>
  driver === 'mongodb'
    ? JSON.stringify({ delete: name, deletes: [{ q: {}, limit: 0 }] })
    : `${['sqlite', 'duckdb', 'firebird'].includes(driver) ? 'DELETE FROM' : 'TRUNCATE TABLE'} ${quoteIdent(driver, name)};`;

export interface TypeGroup { label: string; types: string[] }

/** The type picker's list per driver. Any other type the database accepts can still be typed (Custom type…). */
export const TYPE_GROUPS: Record<string, TypeGroup[]> = {
  postgres: [
    { label: 'Text', types: ['text', 'varchar(255)', 'char(1)'] },
    { label: 'Numbers', types: ['integer', 'bigint', 'smallint', 'numeric(10,2)', 'real', 'double precision', 'bigserial', 'serial'] },
    { label: 'Date & time', types: ['timestamptz', 'timestamp', 'date', 'time', 'interval'] },
    { label: 'Other', types: ['boolean', 'uuid', 'jsonb', 'json', 'bytea'] },
  ],
  mysql: [
    { label: 'Text', types: ['varchar(255)', 'text', 'char(1)', 'mediumtext', 'longtext'] },
    { label: 'Numbers', types: ['int', 'bigint', 'smallint', 'tinyint', 'decimal(10,2)', 'float', 'double'] },
    { label: 'Date & time', types: ['datetime', 'timestamp', 'date', 'time', 'year'] },
    { label: 'Other', types: ['tinyint(1)', 'json', 'blob'] },
  ],
  firebird: [
    { label: 'Text', types: ['VARCHAR(255)', 'CHAR(1)', 'BLOB SUB_TYPE TEXT'] },
    { label: 'Numbers', types: ['INTEGER', 'BIGINT', 'SMALLINT', 'NUMERIC(10,2)', 'DOUBLE PRECISION', 'FLOAT'] },
    { label: 'Date & time', types: ['TIMESTAMP', 'DATE', 'TIME'] },
    { label: 'Other', types: ['BOOLEAN', 'BLOB'] },
  ],
  hana: [
    { label: 'Text', types: ['NVARCHAR(255)', 'VARCHAR(255)', 'NCLOB', 'CLOB'] },
    { label: 'Numbers', types: ['INTEGER', 'BIGINT', 'SMALLINT', 'DECIMAL(10,2)', 'DOUBLE', 'REAL'] },
    { label: 'Date & time', types: ['TIMESTAMP', 'DATE', 'TIME', 'SECONDDATE'] },
    { label: 'Other', types: ['BOOLEAN', 'BLOB', 'VARBINARY(255)'] },
  ],
  db2: [
    { label: 'Text', types: ['VARCHAR(255)', 'CHAR(1)', 'CLOB'] },
    { label: 'Numbers', types: ['INTEGER', 'BIGINT', 'SMALLINT', 'DECIMAL(10,2)', 'DOUBLE', 'REAL'] },
    { label: 'Date & time', types: ['TIMESTAMP', 'DATE', 'TIME'] },
    { label: 'Other', types: ['BLOB', 'XML'] },
  ],
  oracle: [
    { label: 'Text', types: ['VARCHAR2(255)', 'NVARCHAR2(255)', 'CHAR(1)', 'CLOB'] },
    { label: 'Numbers', types: ['NUMBER', 'NUMBER(10)', 'NUMBER(10,2)', 'FLOAT', 'BINARY_DOUBLE'] },
    { label: 'Date & time', types: ['TIMESTAMP', 'DATE', 'TIMESTAMP WITH TIME ZONE'] },
    { label: 'Other', types: ['BLOB', 'RAW(16)'] },
  ],
  mssql: [
    { label: 'Text', types: ['nvarchar(255)', 'varchar(255)', 'nvarchar(max)', 'char(1)', 'uniqueidentifier'] },
    { label: 'Numbers', types: ['int', 'bigint', 'smallint', 'tinyint', 'decimal(10,2)', 'float', 'real', 'money'] },
    { label: 'Date & time', types: ['datetime2', 'datetime', 'date', 'time', 'datetimeoffset'] },
    { label: 'Other', types: ['bit', 'varbinary(max)', 'xml'] },
  ],
  duckdb: [
    { label: 'Text', types: ['VARCHAR', 'TEXT', 'UUID'] },
    { label: 'Numbers', types: ['INTEGER', 'BIGINT', 'SMALLINT', 'DOUBLE', 'DECIMAL(10,2)', 'HUGEINT'] },
    { label: 'Date & time', types: ['TIMESTAMP', 'DATE', 'TIME', 'TIMESTAMPTZ', 'INTERVAL'] },
    { label: 'Other', types: ['BOOLEAN', 'JSON', 'BLOB'] },
  ],
  sqlite: [
    { label: 'Storage classes', types: ['TEXT', 'INTEGER', 'REAL', 'NUMERIC', 'BLOB'] },
  ],
};

export const typeGroups = (driver: string): TypeGroup[] => TYPE_GROUPS[driver] ?? TYPE_GROUPS.postgres;

/** Every listed type; the first is the default for a new column. */
export const typesFor = (driver: string): string[] => typeGroups(driver).flatMap((g) => g.types);

/** Whether `type` is in the driver's list (case ignored), so the picker can show it as a choice. */
export const isListedType = (driver: string, type: string): boolean =>
  typesFor(driver).some((t) => t.toLowerCase() === type.trim().toLowerCase());

/** The usual auto-numbered primary key for a new table, as one SQL type. */
export const ID_COLUMN: Record<string, string> = { postgres: 'bigserial', mysql: 'bigint AUTO_INCREMENT', sqlite: 'INTEGER', duckdb: 'BIGINT', mssql: 'bigint IDENTITY(1,1)', oracle: 'NUMBER GENERATED BY DEFAULT AS IDENTITY', db2: 'BIGINT GENERATED BY DEFAULT AS IDENTITY', hana: 'BIGINT GENERATED BY DEFAULT AS IDENTITY', firebird: 'BIGINT GENERATED BY DEFAULT AS IDENTITY' };

/** The same key as a form column: a listed type, with MySQL's AUTO_INCREMENT as the Auto-number option. */
export const idColumn = (driver: string): TableColumn =>
  driver === 'mysql'
    ? { name: 'id', type: 'bigint', nullable: false, pk: true, auto: true }
    : { name: 'id', type: ID_COLUMN[driver] ?? 'bigserial', nullable: false, pk: true };

/** A name for a new table that the database doesn't have yet: untitled_table_1, untitled_table_2… */
export function untitledName(noun: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  let n = 1;
  while (used.has(`untitled_${noun}_${n}`)) n++;
  return `untitled_${noun}_${n}`;
}

/** A name for a new column that the table doesn't have yet: column_3, column_4… */
export function nextColumnName(taken: string[]): string {
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  let n = taken.length + 1;
  while (used.has(`column_${n}`)) n++;
  return `column_${n}`;
}

/** Whether a column still has the name nextColumnName gave it (so focusing it selects the name, to type over). */
export const isPlaceholderName = (name: string): boolean => /^(column|untitled_(table|collection))_\d+$/.test(name);

/** One choice in a picker: the SQL it puts in, and how the list shows it. */
export interface Choice { value: string; label: string }
export interface ChoiceGroup { label: string; options: Choice[] }

/** An example for the custom type box. */
export const typeExample = (driver: string): string => (driver === 'mysql' ? "enum('a','b')" : driver === 'sqlite' ? 'TEXT' : 'varchar(40)');

/** The type picker's groups. */
export const typeChoices = (driver: string): ChoiceGroup[] =>
  typeGroups(driver).map((g) => ({ label: g.label, options: g.types.map((t) => ({ value: t, label: t })) }));

type Kind = 'time' | 'date' | 'clock' | 'bool' | 'number' | 'uuid' | 'json' | 'text' | 'binary';
/** What a column type holds, roughly, to suggest defaults for it. */
function kindOf(type: string): Kind {
  const t = type.trim().toLowerCase();
  if (t === 'date') return 'date';
  if (/^time(\(|$| with)/.test(t)) return 'clock';
  if (/time|datetime/.test(t)) return 'time';
  if (/^bool|^tinyint\(1\)$/.test(t)) return 'bool';
  if (/uuid/.test(t)) return 'uuid';
  if (/json/.test(t)) return 'json';
  if (/blob|bytea|binary|interval|^enum|^set\(/.test(t)) return 'binary'; // nothing worth suggesting
  if (/int|serial|numeric|decimal|real|double|float|number|year/.test(t)) return 'number';
  return 'text';
}

/**
 * Default value choices for a column of `type`: suggestions for that type first, then ones for any type.
 * "" means no default. Values are SQL as it goes after DEFAULT. MySQL needs parentheses around expression
 * defaults (and around any default of a TEXT, BLOB or JSON column).
 */
export function defaultChoices(driver: string, type: string): ChoiceGroup[] {
  const k = kindOf(type);
  const my = driver === 'mysql', pg = driver === 'postgres';
  const myExpr = my && /text|blob|json/i.test(type); // MySQL: these take only expression defaults
  const s: Choice[] = [];
  const add = (value: string, label: string) => s.push({ value, label });
  switch (k) {
    case 'time':
      add(pg ? 'now()' : 'CURRENT_TIMESTAMP', pg ? 'now()' : 'CURRENT_TIMESTAMP');
      if (pg) add('CURRENT_TIMESTAMP', 'CURRENT_TIMESTAMP');
      break;
    case 'date':
      add(my ? '(CURRENT_DATE)' : 'CURRENT_DATE', 'CURRENT_DATE');
      break;
    case 'clock':
      add(my ? '(CURRENT_TIME)' : 'CURRENT_TIME', 'CURRENT_TIME');
      break;
    case 'bool':
      add(pg ? 'true' : '1', pg ? 'true' : '1 (true)');
      add(pg ? 'false' : '0', pg ? 'false' : '0 (false)');
      break;
    case 'number':
      add('0', '0');
      add('1', '1');
      break;
    case 'uuid':
      if (pg) add('gen_random_uuid()', 'gen_random_uuid()');
      break;
    case 'json':
      add(my ? '(JSON_OBJECT())' : pg ? "'{}'::jsonb" : "'{}'", '{} (empty object)');
      add(my ? '(JSON_ARRAY())' : pg ? "'[]'::jsonb" : "'[]'", '[] (empty array)');
      break;
    case 'text':
      add(myExpr ? "('')" : "''", 'Empty text');
      if (my && !myExpr) add('(UUID())', 'UUID()');
      if (driver === 'sqlite') { // SQLite has no date types: dates live in TEXT
        add('CURRENT_TIMESTAMP', 'CURRENT_TIMESTAMP');
        add('CURRENT_DATE', 'CURRENT_DATE');
      }
      break;
  }
  return [
    ...(s.length ? [{ label: `For ${type.trim() || 'this type'}`, options: s }] : []),
    { label: 'Any type', options: [{ value: '', label: 'No default' }, { value: 'NULL', label: 'NULL' }] },
  ];
}

/**
 * A column of a new table. The optional settings are the form's "more options":
 * dflt is SQL as typed (now(), 'pro', 0); auto numbers new rows; ref points at another table's column;
 * check is a CHECK condition as typed (price > 0).
 */
export interface TableColumn {
  name: string; type: string; nullable: boolean; pk: boolean;
  dflt?: string; unique?: boolean; auto?: boolean; ref?: { table: string; column: string }; check?: string;
}

/** What makes a column number itself, by driver. SQLite: only on a single INTEGER PRIMARY KEY (which numbers itself anyway). */
const AUTO: Record<string, string> = { postgres: ' GENERATED BY DEFAULT AS IDENTITY', mysql: ' AUTO_INCREMENT', mssql: ' IDENTITY(1,1)', oracle: ' GENERATED BY DEFAULT AS IDENTITY', db2: ' GENERATED BY DEFAULT AS IDENTITY', hana: ' GENERATED BY DEFAULT AS IDENTITY', firebird: ' GENERATED BY DEFAULT AS IDENTITY' };

/** CREATE TABLE for SQL databases; a `create` command (JSON) for MongoDB, which has no columns. */
export function createTableSql(driver: string, table: string, cols: TableColumn[]): string {
  if (driver === 'mongodb') return JSON.stringify({ create: table.trim() });
  const q = (s: string) => quoteIdent(driver, s.trim());
  const used = cols.filter((c) => c.name.trim());
  const pks = used.filter((c) => c.pk);
  // SQLite lets key columns hold NULL, except a lone INTEGER PRIMARY KEY, so the others say NOT NULL outright.
  // Elsewhere a single-column key implies it; a multi-column key says it too, which is harmless and clear.
  const keyNeedsNotNull = (c: TableColumn) =>
    pks.length > 1 || (driver === 'sqlite' && !/^integer$/i.test(c.type.trim()));
  const lines = used.map((c) => {
    const pk = pks.length === 1 && c.pk;
    return `  ${q(c.name)} ${c.type.trim()}` +
      (c.auto ? AUTO[driver] ?? '' : '') +
      ((c.pk ? keyNeedsNotNull(c) : !c.nullable) ? ' NOT NULL' : '') +
      (c.dflt?.trim() ? ` DEFAULT ${c.dflt.trim()}` : '') +
      (c.unique && !pk ? ' UNIQUE' : '') +
      (pk ? ' PRIMARY KEY' + (c.auto && driver === 'sqlite' ? ' AUTOINCREMENT' : '') : '') +
      (c.check?.trim() ? ` CHECK (${c.check.trim()})` : '');
  });
  if (pks.length > 1) lines.push(`  PRIMARY KEY (${pks.map((c) => q(c.name)).join(', ')})`);
  // Table-level, as MySQL ignores REFERENCES written on a column.
  for (const c of used) if (c.ref?.table && c.ref.column) lines.push(`  FOREIGN KEY (${q(c.name)}) REFERENCES ${q(c.ref.table)} (${q(c.ref.column)})`);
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

export interface Suggestion { text: string; kind: 'keyword' | 'table' | 'column' }

/** Completions for the word ending at `pos`: columns and tables first, then keywords (in the case you're typing).
 * After `table.` only that table's columns. `from` is where the word starts. */
export function suggest(src: string, pos: number, tables: string[], columns: Record<string, string[]>): { from: number; items: Suggestion[] } {
  const before = src.slice(0, pos);
  const [, qualifier, word] = before.match(/(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*)?$/)! as (string | undefined)[];
  const prefix = (word ?? '').toLowerCase();
  const none = { from: pos, items: [] };
  const inStringOrComment = /'|--|\/\*/.test(before.replace(/'[^']*'|"[^"]*"|--[^\n]*\n|\/\*[\s\S]*?\*\//g, ''));
  if ((!prefix && !qualifier) || inStringOrComment || (!qualifier && KW.has(prefix))) return none;
  // ponytail: aliases aren't resolved; after `u.` every known column is offered
  const own = qualifier && columns[qualifier];
  const cols = own || Object.values(columns).flat();
  const all: Suggestion[] = [
    ...[...new Set(cols)].map((text) => ({ text, kind: 'column' as const })),
    ...(qualifier ? [] : tables.map((text) => ({ text, kind: 'table' as const }))),
    ...(qualifier ? [] : [...KW].map((k) => ({ text: word === word?.toUpperCase() ? k.toUpperCase() : k, kind: 'keyword' as const }))),
  ];
  const items = all.filter((s) => s.text.toLowerCase().startsWith(prefix) && s.text.toLowerCase() !== prefix).slice(0, 8);
  return { from: pos - prefix.length, items };
}

/** Postgres reads "x" as a column name; if that's why `sql` failed, says how to write the text value instead. */
export function quoteHint(sql: string, error: string): string {
  const name = error.match(/column "(.+)" does not exist/)?.[1];
  return name && sql.includes(`"${name}"`) ? `\nHint: for a text value, use single quotes: ${literal('postgres', name)}` : '';
}

/** UPDATE one cell of the row identified by `keys` (its primary key). `value` null sets NULL. SQL only. */
export function updateCellSql(driver: string, table: string, column: string, value: string | null, keys: [string, string][]): string {
  return updateRowSql(driver, table, [[column, value]], keys);
}

/** UPDATE of several columns of the one row `keys` (its primary key) picks out. */
export function updateRowSql(driver: string, table: string, set: [string, string | null][], keys: [string, string][]): string {
  const q = (s: string) => quoteIdent(driver, s);
  const sets = set.map(([c, v]) => `${q(c)} = ${v === null ? 'NULL' : literal(driver, v)}`).join(', ');
  return `UPDATE ${q(table)} SET ${sets} WHERE ${keys.map(([k, v]) => `${q(k)} = ${literal(driver, v)}`).join(' AND ')};`;
}

/** Deletes the one row `keys` (its primary key) picks out. */
export function deleteRowSql(driver: string, table: string, keys: [string, string][]): string {
  const q = (s: string) => quoteIdent(driver, s);
  return `DELETE FROM ${q(table)} WHERE ${keys.map(([k, v]) => `${q(k)} = ${literal(driver, v)}`).join(' AND ')};`;
}

/**
 * The table a query's rows can be edited in: only `SELECT * | plain columns FROM one_table [WHERE / ORDER BY / LIMIT]`,
 * so each cell is that table's column of the same name. Anything else (joins, aliases, expressions, schema.table): null.
 */
export function editableTable(driver: string, sql: string): string | null {
  const id = driver === 'mysql' ? '(?:`[^`]+`|[A-Za-z_]\\w*)' : '(?:"[^"]+"|[A-Za-z_]\\w*)';
  const m = sql.replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*/, '').match(
    new RegExp(`^\\s*select\\s+(?:\\*|${id}(?:\\s*,\\s*${id})*)\\s+from\\s+(${id})(\\s+(?:where|order\\s+by|limit|offset)\\b[\\s\\S]*?)?\\s*;?\\s*$`, 'i'),
  );
  if (!m || /\b(join|union|intersect|except|group)\b|;/i.test(m[2] ?? '')) return null;
  const t = m[1];
  if (t[0] === '"' || t[0] === '`') return t.slice(1, -1);
  return driver === 'postgres' ? t.toLowerCase() : t; // Postgres folds unquoted names
}

/**
 * A file name (no extension) for exporting a query's rows: the first table it reads from plus the date and time
 * (`orders_2026-12-15_1412`), or `fallback` (the database, say) when no table can be told. Safe for any file system.
 */
export function exportName(sql: string, fallback: string, now = new Date()): string {
  const noComments = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
  const m = noComments.match(/\bfrom\s+((?:(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|\w+)\.)*)("[^"]+"|`[^`]+`|\[[^\]]+\]|\w+)/i);
  const clean = (s: string) => s.replace(/^["`[]|["`\]]$/g, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '');
  const base = clean(m?.[2] ?? '') || clean(fallback) || 'query';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${base}_${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}`;
}

// Words that are SQL and nothing else, so typing one in lower case is safe to shout. Left out: names a column or table may
// well have (key, index, column, default, all, add, true, false, using …) and left / right, which are functions too.
const SHOUT = new Set(
  ('select from where join inner outer full cross on and or not in is null as group by order having limit offset insert into values ' +
    'update set delete create table view drop alter union distinct case when then else end asc desc like ilike between exists with returning').split(' '),
);

/**
 * The keyword just typed, when it should become upper case: `pos` is the caret, just after the space or line break that
 * ended the word. Returns where the word starts and its upper-case form; null for anything else (already upper case or
 * mixed, a name after a dot, inside a string, quote or comment, not a plain keyword).
 */
export function shoutKeyword(src: string, pos: number): { from: number; to: number; text: string } | null {
  const m = src.slice(0, pos - 1).match(/(^|[^\w."`$])([a-z]+)$/); // lower case only: SeLeCt or Select was typed that way on purpose
  if (!m || !SHOUT.has(m[2]) || !/\s/.test(src[pos - 1] ?? '')) return null;
  const before = src.slice(0, pos - 1 - m[2].length);
  if (/'|--|\/\*|"/.test(before.replace(/'[^']*'|"[^"]*"|--[^\n]*\n|\/\*[\s\S]*?\*\//g, ''))) return null;
  return { from: pos - 1 - m[2].length, to: pos - 1, text: m[2].toUpperCase() };
}

// Query params: variables like :name in a query, filled in from a dialog before it runs.
export type ParamFormat = 'colon' | 'dollar' | 'at' | 'brace';
export const PARAM_FORMATS: [ParamFormat, string, string][] = [['colon', 'Colon :name', ':name'], ['dollar', 'Dollar $name', '$name'], ['at', 'At @name', '@name'], ['brace', 'Braces {{name}}', '{{name}}']];
const VAR: Record<ParamFormat, string> = {
  colon: '(?<![:\\w]):([A-Za-z_]\\w*)', // not ::cast
  dollar: '\\$([A-Za-z_]\\w*)',
  at: '(?<![@\\w])@([A-Za-z_]\\w*)',
  brace: '\\{\\{\\s*([A-Za-z_]\\w*)\\s*\\}\\}',
};

/** Rewrites every variable outside comments (and, unless `inQuotes`, outside 'strings') with fn(name, insideString). */
function mapParams(sql: string, fmt: ParamFormat, inQuotes: boolean, fn: (name: string, inStr: boolean) => string): string {
  const v = VAR[fmt];
  const re = new RegExp(`(--[^\\n]*|/\\*[\\s\\S]*?\\*/)|('(?:[^']|'')*'?|"(?:[^"]|"")*"?)|${v}`, 'g');
  return sql.replace(re, (m, com, str, name) => {
    if (com) return m;
    if (str) return inQuotes && str[0] === "'" ? str.replace(new RegExp(v, 'g'), (_: string, n: string) => fn(n, true)) : m;
    return fn(name, false);
  });
}

/** The variable names in `sql`, in order of first use. */
export function paramNames(sql: string, fmt: ParamFormat, inQuotes: boolean): string[] {
  const names = new Set<string>();
  mapParams(sql, fmt, inQuotes, (n) => (names.add(n), ''));
  return [...names];
}

/** `sql` with each variable replaced by its value as a SQL literal: numbers and NULL as typed, anything else quoted. */
export function bindParams(sql: string, fmt: ParamFormat, inQuotes: boolean, values: Record<string, string>): string {
  return mapParams(sql, fmt, inQuotes, (n, inStr) => {
    const v = values[n] ?? '';
    const q = v.replace(/'/g, "''");
    return inStr ? q : /^-?\d+(\.\d+)?$/.test(v) ? v : /^null$/i.test(v) ? 'NULL' : `'${q}'`;
  });
}
