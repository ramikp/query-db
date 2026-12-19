// Diagrams. A table's: the table in the middle, the tables it references on the left, the tables that reference it on
// the right. The database's: every table, referenced tables to the left of the ones that reference them. A curve per
// foreign key column. Keys and columns are read with plain SELECTs per driver (no MongoDB: no keys).
import type { Grid } from './api';
import { literal, quoteIdent } from './sql';

/** A foreign key column: [from table, from column, to table, to column (null: SQLite's implicit primary key)]. */
export type Fk = [string, string, string, string | null];

/** Foreign keys from or to `table` (null: all of them), one row per column: from_table, from_column, to_table, to_column. */
export function foreignKeysSql(driver: string, table: string | null): string | null {
  const t = literal(driver, table ?? '');
  const ns = 'current_schema()::regnamespace';
  if (driver === 'postgres')
    return `SELECT cl.relname AS from_table, a.attname AS from_column, fcl.relname AS to_table, af.attname AS to_column
FROM pg_constraint c
JOIN pg_class cl ON cl.oid = c.conrelid
JOIN pg_class fcl ON fcl.oid = c.confrelid
CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(col, fcol)
JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.col
JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = k.fcol
WHERE c.contype = 'f'
  AND ${table === null ? `cl.relnamespace = ${ns}` : `((cl.relname = ${t} AND cl.relnamespace = ${ns}) OR (fcl.relname = ${t} AND fcl.relnamespace = ${ns}))`}
ORDER BY 1, 2`;
  if (driver === 'mysql')
    return `SELECT table_name AS from_table, column_name AS from_column, referenced_table_name AS to_table, referenced_column_name AS to_column
FROM information_schema.key_column_usage
WHERE table_schema = database() AND referenced_table_name IS NOT NULL${table === null ? '' : ` AND (table_name = ${t} OR referenced_table_name = ${t})`}
ORDER BY 1, 2`;
  if (driver === 'firebird')
    return `SELECT TRIM(rc.RDB$RELATION_NAME) AS from_table, TRIM(s.RDB$FIELD_NAME) AS from_column, TRIM(pk.RDB$RELATION_NAME) AS to_table, TRIM(ps.RDB$FIELD_NAME) AS to_column
FROM RDB$REF_CONSTRAINTS r
JOIN RDB$RELATION_CONSTRAINTS rc ON rc.RDB$CONSTRAINT_NAME = r.RDB$CONSTRAINT_NAME
JOIN RDB$RELATION_CONSTRAINTS pk ON pk.RDB$CONSTRAINT_NAME = r.RDB$CONST_NAME_UQ
JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = rc.RDB$INDEX_NAME
JOIN RDB$INDEX_SEGMENTS ps ON ps.RDB$INDEX_NAME = pk.RDB$INDEX_NAME AND ps.RDB$FIELD_POSITION = s.RDB$FIELD_POSITION${table === null ? '' : `
WHERE rc.RDB$RELATION_NAME = ${t} OR pk.RDB$RELATION_NAME = ${t}`}
ORDER BY 1, 2`;
  if (driver === 'hana')
    return `SELECT TABLE_NAME AS from_table, COLUMN_NAME AS from_column, REFERENCED_TABLE_NAME AS to_table, REFERENCED_COLUMN_NAME AS to_column
FROM SYS.REFERENTIAL_CONSTRAINTS
WHERE SCHEMA_NAME = CURRENT_SCHEMA AND REFERENCED_SCHEMA_NAME = CURRENT_SCHEMA${table === null ? '' : ` AND (TABLE_NAME = ${t} OR REFERENCED_TABLE_NAME = ${t})`}
ORDER BY 1, 2`;
  if (driver === 'db2')
    return `SELECT k.TABNAME AS from_table, k.COLNAME AS from_column, r.REFTABNAME AS to_table, pk.COLNAME AS to_column
FROM SYSCAT.REFERENCES r
JOIN SYSCAT.KEYCOLUSE k ON k.CONSTNAME = r.CONSTNAME AND k.TABSCHEMA = r.TABSCHEMA
JOIN SYSCAT.KEYCOLUSE pk ON pk.CONSTNAME = r.REFKEYNAME AND pk.TABSCHEMA = r.REFTABSCHEMA AND pk.COLSEQ = k.COLSEQ
WHERE r.TABSCHEMA = CURRENT SCHEMA${table === null ? '' : ` AND (r.TABNAME = ${t} OR r.REFTABNAME = ${t})`}
ORDER BY 1, 2`;
  if (driver === 'oracle')
    return `SELECT a.table_name AS from_table, a.column_name AS from_column, p.table_name AS to_table, b.column_name AS to_column
FROM user_constraints c
JOIN user_cons_columns a ON a.constraint_name = c.constraint_name
JOIN user_constraints p ON p.constraint_name = c.r_constraint_name
JOIN user_cons_columns b ON b.constraint_name = p.constraint_name AND b.position = a.position
WHERE c.constraint_type = 'R'${table === null ? '' : ` AND (a.table_name = ${t} OR p.table_name = ${t})`}
ORDER BY 1, 2`;
  if (driver === 'mssql')
    return `SELECT OBJECT_NAME(fk.parent_object_id) AS from_table, pc.name AS from_column, OBJECT_NAME(fk.referenced_object_id) AS to_table, rc.name AS to_column
FROM sys.foreign_key_columns fk
JOIN sys.columns pc ON pc.object_id = fk.parent_object_id AND pc.column_id = fk.parent_column_id
JOIN sys.columns rc ON rc.object_id = fk.referenced_object_id AND rc.column_id = fk.referenced_column_id
WHERE OBJECTPROPERTY(fk.parent_object_id, 'SchemaId') = SCHEMA_ID()${table === null ? '' : ` AND (OBJECT_NAME(fk.parent_object_id) = ${t} OR OBJECT_NAME(fk.referenced_object_id) = ${t})`}
ORDER BY 1, 2`;
  if (driver === 'duckdb')
    return `SELECT table_name AS from_table, unnest(constraint_column_names) AS from_column, referenced_table AS to_table, unnest(referenced_column_names) AS to_column
FROM duckdb_constraints()
WHERE constraint_type = 'FOREIGN KEY' AND schema_name = current_schema()${table === null ? '' : ` AND (table_name = ${t} OR referenced_table = ${t})`}
ORDER BY 1, 2`;
  if (driver === 'sqlite')
    return `SELECT m.name AS from_table, f."from" AS from_column, f."table" AS to_table, f."to" AS to_column
FROM sqlite_master m, pragma_foreign_key_list(m.name) f
WHERE m.type = 'table'${table === null ? '' : ` AND (m.name = ${t} OR f."table" = ${t})`}
ORDER BY 1, 2`;
  return null;
}

/** Every table's columns: table, column, type, key ('PRI' for the primary key). Views are left out. */
export function allColumnsSql(driver: string): string | null {
  if (driver === 'postgres')
    return `SELECT c.table_name, c.column_name, c.udt_name,
  CASE WHEN EXISTS (SELECT 1 FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage k ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema AND k.table_name = tc.table_name
    WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = c.table_schema AND tc.table_name = c.table_name AND k.column_name = c.column_name)
  THEN 'PRI' ELSE '' END AS key
FROM information_schema.columns c
JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
WHERE c.table_schema = current_schema()
ORDER BY c.table_name, c.ordinal_position`;
  if (driver === 'mysql')
    return `SELECT c.table_name, c.column_name, c.column_type, c.column_key
FROM information_schema.columns c
JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
WHERE c.table_schema = database()
ORDER BY c.table_name, c.ordinal_position`;
  if (driver === 'firebird')
    return `SELECT TRIM(rf.RDB$RELATION_NAME), TRIM(rf.RDB$FIELD_NAME), TRIM(CASE f.RDB$FIELD_TYPE WHEN 7 THEN 'SMALLINT' WHEN 8 THEN 'INTEGER' WHEN 10 THEN 'FLOAT' WHEN 12 THEN 'DATE' WHEN 13 THEN 'TIME' WHEN 14 THEN 'CHAR' WHEN 16 THEN 'BIGINT' WHEN 23 THEN 'BOOLEAN' WHEN 27 THEN 'DOUBLE' WHEN 35 THEN 'TIMESTAMP' WHEN 37 THEN 'VARCHAR' WHEN 261 THEN 'BLOB' ELSE 'OTHER' END),
  CASE WHEN EXISTS (SELECT 1 FROM RDB$RELATION_CONSTRAINTS rc JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = rc.RDB$INDEX_NAME WHERE rc.RDB$RELATION_NAME = rf.RDB$RELATION_NAME AND rc.RDB$CONSTRAINT_TYPE = 'PRIMARY KEY' AND s.RDB$FIELD_NAME = rf.RDB$FIELD_NAME) THEN 'PRI' ELSE '' END
FROM RDB$RELATION_FIELDS rf
JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME = rf.RDB$FIELD_SOURCE
JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = rf.RDB$RELATION_NAME AND COALESCE(r.RDB$SYSTEM_FLAG, 0) = 0 AND r.RDB$VIEW_BLR IS NULL
ORDER BY 1, rf.RDB$FIELD_POSITION`;
  if (driver === 'hana')
    return `SELECT c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE_NAME,
  CASE WHEN EXISTS (SELECT 1 FROM SYS.CONSTRAINTS k WHERE k.SCHEMA_NAME = c.SCHEMA_NAME AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME AND k.IS_PRIMARY_KEY = 'TRUE') THEN 'PRI' ELSE '' END
FROM SYS.TABLE_COLUMNS c
WHERE c.SCHEMA_NAME = CURRENT_SCHEMA
ORDER BY c.TABLE_NAME, c.POSITION`;
  if (driver === 'db2')
    return `SELECT c.TABNAME, c.COLNAME, c.TYPENAME, CASE WHEN c.KEYSEQ IS NOT NULL THEN 'PRI' ELSE '' END
FROM SYSCAT.COLUMNS c
JOIN SYSCAT.TABLES t ON t.TABSCHEMA = c.TABSCHEMA AND t.TABNAME = c.TABNAME AND t.TYPE = 'T'
WHERE c.TABSCHEMA = CURRENT SCHEMA
ORDER BY c.TABNAME, c.COLNO`;
  if (driver === 'oracle')
    return `SELECT c.table_name, c.column_name, c.data_type,
  CASE WHEN EXISTS (SELECT 1 FROM user_constraints k JOIN user_cons_columns kc ON kc.constraint_name = k.constraint_name
    WHERE k.constraint_type = 'P' AND k.table_name = c.table_name AND kc.column_name = c.column_name) THEN 'PRI' ELSE '' END
FROM user_tab_columns c
JOIN user_tables t ON t.table_name = c.table_name
ORDER BY c.table_name, c.column_id`;
  if (driver === 'mssql')
    return `SELECT c.table_name, c.column_name, c.data_type,
  CASE WHEN EXISTS (SELECT 1 FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage k ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema AND k.table_name = tc.table_name
    WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = c.table_schema AND tc.table_name = c.table_name AND k.column_name = c.column_name)
  THEN 'PRI' ELSE '' END
FROM information_schema.columns c
JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
WHERE c.table_schema = SCHEMA_NAME()
ORDER BY c.table_name, c.ordinal_position`;
  if (driver === 'duckdb')
    return `SELECT c.table_name, c.column_name, c.data_type,
  CASE WHEN EXISTS (SELECT 1 FROM duckdb_constraints() k WHERE k.table_name = c.table_name AND k.constraint_type = 'PRIMARY KEY' AND list_contains(k.constraint_column_names, c.column_name)) THEN 'PRI' ELSE '' END
FROM information_schema.columns c
JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
WHERE c.table_schema = current_schema()
ORDER BY c.table_name, c.ordinal_position`;
  if (driver === 'sqlite')
    return `SELECT m.name, p.name, p.type, CASE WHEN p.pk > 0 THEN 'PRI' ELSE '' END
FROM sqlite_master m, pragma_table_info(m.name) p
WHERE m.type = 'table' AND substr(m.name, 1, 7) <> 'sqlite_'
ORDER BY m.name, p.cid`;
  return null;
}

/** allColumnsSql's rows as each table's diagram columns. */
export function columnsByTable(g: Grid, fks: Fk[]): Record<string, Col[]> {
  const fk = new Set(fks.map((f) => `${f[0]}|${f[1]}`));
  const out: Record<string, Col[]> = {};
  for (const [t, c, type, key] of g.rows) {
    const name = c ?? '';
    (out[t ?? ''] ??= []).push({ name, type: type ?? '', pk: /PRI/i.test(key ?? ''), fk: fk.has(`${t}|${name}`) });
  }
  return out;
}

export const fksOf = (g: Grid): Fk[] => g.rows.map((r) => [r[0] ?? '', r[1] ?? '', r[2] ?? '', r[3]]);

export type Col = { name: string; type: string; pk: boolean; fk: boolean };
export type Box = { name: string; cols: Col[]; x: number; y: number; h: number; main: boolean };
export type Link = { d: string; a: [number, number]; b: [number, number]; from: string; to: string }; // path, the foreign key end, the referenced end, their tables
export type Layout = { boxes: Box[]; links: Link[]; w: number; h: number };

export const W = 240, HEAD = 34, ROW = 24;
const GAP_X = 120, GAP_Y = 28, PAD = 24;

/** Structure rows (name, type, nullable, default, key) as diagram columns. */
export const colsOf = (g: Grid | null, fkCols: Set<string>): Col[] =>
  (g?.rows ?? []).map((r) => ({ name: r[0] ?? '', type: r[1] ?? '', pk: /PRI/i.test(r[4] ?? ''), fk: fkCols.has(r[0] ?? '') }));

/** Places the boxes in three columns and draws each foreign key column as a curve between the two rows. */
export function layout(table: string, fks: Fk[], cols: Record<string, Col[]>): Layout {
  const left = [...new Set(fks.filter((f) => f[0] === table && f[2] !== table).map((f) => f[2]))];
  const right = [...new Set(fks.filter((f) => f[2] === table && f[0] !== table).map((f) => f[0]))];
  const height = (name: string) => HEAD + Math.max(1, cols[name]?.length ?? 0) * ROW;
  const stack = (names: string[]) => names.reduce((s, n) => s + height(n), 0) + Math.max(0, names.length - 1) * GAP_Y;
  const H = Math.max(stack(left), height(table), stack(right));
  const x = { left: PAD, main: PAD + (left.length ? W + GAP_X : 0) };
  const xr = x.main + W + GAP_X;

  const boxes: Box[] = [];
  const place = (names: string[], bx: number, main = false) => {
    let y = PAD + (H - stack(names)) / 2;
    for (const name of names) {
      boxes.push({ name, cols: cols[name] ?? [], x: bx, y, h: height(name), main });
      y += height(name) + GAP_Y;
    }
  };
  place(left, x.left);
  place([table], x.main, true);
  place(right, xr);

  const main = boxes.find((b) => b.main)!;
  const side = (name: string, s: 'l' | 'r') => boxes.find((b) => b.name === name && !b.main && (s === 'l' ? b.x < main.x : b.x > main.x))!;
  /** The y of a column's row (the header's middle when it isn't known). */
  const rowY = (b: Box, col: string | null) => {
    const i = col === null ? b.cols.findIndex((c) => c.pk) : b.cols.findIndex((c) => c.name === col);
    return b.y + (i < 0 ? HEAD / 2 : HEAD + i * ROW + ROW / 2);
  };
  const curve = (x1: number, y1: number, x2: number, y2: number) => {
    const dx = Math.max(40, Math.abs(x2 - x1) / 2) * Math.sign(x2 - x1 || 1);
    return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
  };

  const links: Link[] = [];
  for (const [ft, fc, tt, tc] of fks) {
    if (ft === table && tt === table) {
      // a key to its own table: a loop out of the right edge
      const x0 = main.x + W, y1 = rowY(main, fc), y2 = rowY(main, tc);
      links.push({ d: `M${x0},${y1} C${x0 + 60},${y1} ${x0 + 60},${y2} ${x0},${y2}`, a: [x0, y1], b: [x0, y2], from: ft, to: tt });
    } else if (ft === table) {
      const to = side(tt, 'l'), a: [number, number] = [main.x, rowY(main, fc)], b: [number, number] = [to.x + W, rowY(to, tc)];
      links.push({ d: curve(a[0], a[1], b[0], b[1]), a, b, from: ft, to: tt });
    } else {
      const from = side(ft, 'r'), a: [number, number] = [from.x, rowY(from, fc)], b: [number, number] = [main.x + W, rowY(main, tc)];
      links.push({ d: curve(a[0], a[1], b[0], b[1]), a, b, from: ft, to: tt });
    }
  }
  const self = fks.some((f) => f[0] === table && f[2] === table);
  return { boxes, links, w: (right.length ? xr + W : x.main + W + (self ? 70 : 0)) + PAD, h: H + PAD * 2 };
}

/**
 * Every table: referenced tables to the left of the ones that reference them (a column per step), each column in the
 * order that keeps lines short, wrapping into more columns when one gets much taller than the whole is wide.
 * Tables with no keys either way come last.
 */
export function layoutAll(fks: Fk[], cols: Record<string, Col[]>): Layout {
  const names = Object.keys(cols).sort();
  const known = new Set(names);
  const keys = fks.filter((f) => known.has(f[0]) && known.has(f[2]));
  const refs = new Map(names.map((n) => [n, new Set<string>()]));
  for (const [ft, , tt] of keys) if (ft !== tt) refs.get(ft)!.add(tt);
  const linked = new Set(keys.flatMap((f) => [f[0], f[2]]));

  // step: 1 + the highest step of the tables it references (capped, so a cycle of keys ends)
  const step = new Map(names.map((n) => [n, 0]));
  for (let k = 0, changed = true; changed && k < names.length; k++) {
    changed = false;
    for (const n of names)
      for (const r of refs.get(n)!) {
        const v = step.get(r)! + 1;
        if (v > step.get(n)! && v < names.length) (step.set(n, v), (changed = true));
      }
  }

  const height = (n: string) => HEAD + Math.max(1, cols[n].length) * ROW;
  const area = names.reduce((s, n) => s + (height(n) + GAP_Y) * (W + GAP_X), 0);
  const maxH = Math.max(...names.map(height), Math.sqrt(area) * 0.8);

  const boxes: Box[] = [];
  const at = new Map<string, Box>();
  let x = PAD;
  const column = (group: string[], order: (n: string) => number) => {
    let y = PAD, used = false;
    for (const n of [...group].sort((a, b) => order(a) - order(b) || a.localeCompare(b))) {
      if (used && y + height(n) > PAD + maxH) ((x += W + GAP_X), (y = PAD));
      const b: Box = { name: n, cols: cols[n], x, y, h: height(n), main: false };
      boxes.push(b);
      at.set(n, b);
      y += height(n) + GAP_Y;
      used = true;
    }
    if (used) x += W + GAP_X;
  };
  const top = Math.max(0, ...[...linked].map((n) => step.get(n)!));
  for (let s = 0; s <= top; s++) {
    // beside the tables they reference: by the mean height of those
    const near = (n: string) => {
      const ys = [...refs.get(n)!].map((r) => at.get(r)).filter((b): b is Box => !!b).map((b) => b.y);
      return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0;
    };
    column([...linked].filter((n) => step.get(n) === s), near);
  }
  column(names.filter((n) => !linked.has(n)), () => 0);

  const rowY = (b: Box, col: string | null) => {
    const i = col === null ? b.cols.findIndex((c) => c.pk) : b.cols.findIndex((c) => c.name === col);
    return b.y + (i < 0 ? HEAD / 2 : HEAD + i * ROW + ROW / 2);
  };
  const links: Link[] = [];
  for (const [ft, fc, tt, tc] of keys) {
    const f = at.get(ft)!, t = at.get(tt)!, y1 = rowY(f, fc), y2 = rowY(t, tc);
    if (f.x === t.x) {
      // same column (or its own table): a loop out of the right edge
      const x0 = f.x + W, out = 40 + Math.min(60, Math.abs(y2 - y1) / 6);
      links.push({ d: `M${x0},${y1} C${x0 + out},${y1} ${x0 + out},${y2} ${x0},${y2}`, a: [x0, y1], b: [x0, y2], from: ft, to: tt });
      continue;
    }
    const a: [number, number] = [f.x > t.x ? f.x : f.x + W, y1], b: [number, number] = [f.x > t.x ? t.x + W : t.x, y2];
    const dx = Math.max(40, Math.abs(b[0] - a[0]) / 2) * Math.sign(b[0] - a[0]);
    links.push({ d: `M${a[0]},${a[1]} C${a[0] + dx},${a[1]} ${b[0] - dx},${b[1]} ${b[0]},${b[1]}`, a, b, from: ft, to: tt });
  }
  return { boxes, links, w: Math.max(x - GAP_X + PAD + 60, PAD * 2 + W), h: Math.max(PAD * 2, ...boxes.map((b) => b.y + b.h + PAD)) };
}

/** The colours an exported image is drawn in (the theme's, read when exporting). */
export type Palette = { bg: string; surface: string; head: string; mainHead: string; border: string; soft: string; text: string; muted: string; accent: string; line: string; pk: string };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A standalone SVG of a diagram: what the canvas shows, without the zoom controls. */
export function toSvg(shape: Layout, c: Palette): string {
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${shape.w}" height="${shape.h}" viewBox="0 0 ${shape.w} ${shape.h}" font-family="-apple-system, 'Segoe UI', system-ui, sans-serif" font-size="12">`,
    `<rect width="100%" height="100%" fill="${c.bg}"/>`,
  ];
  for (const l of shape.links)
    out.push(
      `<path d="${l.d}" fill="none" stroke="${c.line}" stroke-width="1.5"/>`,
      `<circle cx="${l.a[0]}" cy="${l.a[1]}" r="3.5" fill="${c.accent}"/>`,
      `<circle cx="${l.b[0]}" cy="${l.b[1]}" r="3.5" fill="${c.surface}" stroke="${c.line}" stroke-width="1.5"/>`,
    );
  for (const b of shape.boxes) {
    const id = `clip${shape.boxes.indexOf(b)}`;
    out.push(
      `<clipPath id="${id}"><rect x="${b.x}" y="${b.y}" width="${W}" height="${b.h}" rx="10"/></clipPath>`,
      `<g clip-path="url(#${id})">`,
      `<rect x="${b.x}" y="${b.y}" width="${W}" height="${b.h}" fill="${c.surface}"/>`,
      `<rect x="${b.x}" y="${b.y}" width="${W}" height="${HEAD}" fill="${b.main ? c.mainHead : c.head}"/>`,
      `<line x1="${b.x}" y1="${b.y + HEAD}" x2="${b.x + W}" y2="${b.y + HEAD}" stroke="${c.soft}"/>`,
      `<text x="${b.x + 12}" y="${b.y + HEAD / 2 + 4}" font-weight="650" fill="${c.text}">${esc(cut(b.name, 30))}</text>`,
    );
    b.cols.forEach((col, i) => {
      const y = b.y + HEAD + i * ROW;
      if (i) out.push(`<line x1="${b.x}" y1="${y}" x2="${b.x + W}" y2="${y}" stroke="${c.soft}"/>`);
      const mark = col.pk ? 'PK' : col.fk ? 'FK' : '';
      if (mark) out.push(`<text x="${b.x + 12}" y="${y + ROW / 2 + 3.5}" font-size="9.5" font-weight="700" fill="${col.pk ? c.pk : c.accent}">${mark}</text>`);
      out.push(
        `<text x="${b.x + 38}" y="${y + ROW / 2 + 4}" fill="${c.text}">${esc(cut(col.name, 20))}</text>`,
        `<text x="${b.x + W - 12}" y="${y + ROW / 2 + 4}" text-anchor="end" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="11" fill="${c.muted}">${esc(cut(col.type, 14))}</text>`,
      );
    });
    out.push('</g>', `<rect x="${b.x + 0.5}" y="${b.y + 0.5}" width="${W - 1}" height="${b.h - 1}" rx="10" fill="none" stroke="${b.main ? c.accent : c.border}" stroke-width="${b.main ? 1.5 : 1}"/>`);
  }
  out.push('</svg>');
  return out.join('\n');
}

/** An SVG drawn into a PNG, `scale` times its size (less if that's over what a canvas can hold). */
export async function svgToPng(svg: string, w: number, h: number, scale = 2): Promise<Uint8Array> {
  const s = Math.max(0.25, Math.min(scale, 16000 / Math.max(w, h), Math.sqrt(120_000_000 / (w * h))));
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * s);
    canvas.height = Math.round(h * s);
    const g = canvas.getContext('2d')!;
    g.scale(s, s);
    g.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
    if (!blob) throw new Error('The diagram is too large to export as PNG. Try SVG instead.');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Relationships looked at per type to find which labels it joins. */
export const NEO_SAMPLE = 1000;

/**
 * Neo4j has no foreign keys: this finds which labels each relationship type joins (columns from_label, rel, to_label).
 * `types`: the relationship types. null when there are none.
 */
export function relationshipsCypher(types: string[]): string | null {
  const name = (s: string) => '`' + s.replace(/`/g, '``') + '`';
  const text = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  return types.map((t) =>
    `MATCH (a)-[:${name(t)}]->(b) WITH a, b LIMIT ${NEO_SAMPLE} UNWIND labels(a) AS from_label UNWIND labels(b) AS to_label RETURN DISTINCT from_label, ${text(t)} AS rel, to_label`,
  ).join('\nUNION ALL\n') || null;
}

/**
 * Neo4j's diagram: a box per label with its properties, then a `[:TYPE]` row for each relationship leaving it,
 * with a line from that row to every label it reaches. `props`: each label's structure rows.
 */
export function graphShape(rels: Grid | null, props: Record<string, Grid | null>): { fks: Fk[]; cols: Record<string, Col[]> } {
  const at = (n: string) => rels?.columns.indexOf(n) ?? -1;
  const fks: Fk[] = (rels?.rows ?? []).map((r): Fk => [r[at('from_label')] ?? '', `[:${r[at('rel')]}]`, r[at('to_label')] ?? '', null])
    .filter((f) => f[0] in props && f[2] in props)
    .sort((a, b) => `${a[0]}|${a[1]}|${a[2]}`.localeCompare(`${b[0]}|${b[1]}|${b[2]}`));
  const cols = Object.fromEntries(Object.entries(props).map(([label, g]) => {
    const own = fks.filter((f) => f[0] === label);
    const out = [...new Set(own.map((f) => f[1]))].map((name) =>
      ({ name, type: own.filter((f) => f[1] === name).map((f) => f[2]).join(', '), pk: false, fk: true }));
    return [label, [...colsOf(g, new Set()), ...out]];
  }));
  return { fks, cols };
}
