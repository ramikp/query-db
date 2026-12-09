// Unsaved changes to a table's rows: edited cells, rows marked for deletion and new rows. They live on the tab
// (so they survive switching tabs) until ⌘S saves them or Discard drops them. Rows are named by their primary key,
// so the changes still find their rows after a reload or on another page.
import { deleteRowSql, insertRowSql, updateRowSql } from './sql';

type Row = (string | null)[];
export type RowChange = { keys: [string, string][]; set: Record<string, string | null>; del: boolean };
export interface Pending {
  table: string;
  pk: string[]; // the primary key's columns, in order
  rows: Record<string, RowChange>; // by rowId(keys)
  added: Record<string, string>[]; // new rows: column → typed value ('' or missing: its default)
}

export const newPending = (table: string): Pending => ({ table, pk: [], rows: {}, added: [] });

export const rowId = (keys: [string, string][]) => JSON.stringify(keys.map(([, v]) => v));

/** The id of a grid row, for looking up its change; null when the grid lacks a key column (or no change is kept). */
export function idOf(p: Pending, columns: string[], row: Row): string | null {
  if (!p.pk.length) return null;
  const vals = p.pk.map((c) => (columns.includes(c) ? row[columns.indexOf(c)] : null));
  return vals.some((v) => v == null) ? null : JSON.stringify(vals);
}

const live = (r: RowChange) => r.del || Object.keys(r.set).length > 0;

/** How many rows are edited, deleted and added. */
export function counts(p: Pending | null | undefined) {
  const rows = p ? Object.values(p.rows).filter(live) : [];
  const deleted = rows.filter((r) => r.del).length;
  return { edited: rows.length - deleted, deleted, added: p?.added.length ?? 0, all: rows.length + (p?.added.length ?? 0) };
}

/** "2 edited, 1 new, 3 deleted". */
export function summary(p: Pending | null | undefined) {
  const c = counts(p);
  return [c.edited && `${c.edited} edited`, c.added && `${c.added} new`, c.deleted && `${c.deleted} deleted`].filter(Boolean).join(', ');
}

/** The statement for one kept row change (null when nothing is left to do). */
export function rowSql(driver: string, p: Pending, r: RowChange): [string, string] | null {
  if (r.del) return ['Deleted row', deleteRowSql(driver, p.table, r.keys)];
  const set = Object.entries(r.set);
  return set.length ? ['Edited row', updateRowSql(driver, p.table, set, r.keys)] : null;
}

/** The INSERT for a new row: empty boxes are left out, so those columns get their default. */
export const addedSql = (driver: string, p: Pending, a: Record<string, string>) =>
  insertRowSql(driver, p.table, Object.entries(a).filter(([, v]) => v !== '' && v != null));
