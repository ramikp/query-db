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
