// Editing one grid cell, shared by the inline editor and the long-value dialog.
import { api } from './api';

type Row = (string | null)[];

/** The primary key that picks out `row`, as [column, value] pairs. Throws why the cell can't be changed:
 * without a key there's no safe way to name a single row. */
export async function rowKey(table: string, columns: string[], row: Row, column: string): Promise<[string, string][]> {
  // Structure rows: name, type, nullable, default, key ("PRI" in MySQL, "PRIMARY KEY" elsewhere).
  const { rows } = await api.structure(table);
  if (!rows.some((r) => r[0] === column)) throw new Error(`${column} is not a column of ${table}.`);
  const pk = rows.filter((r) => /\bPRI/.test(r[4] ?? '')).map((r) => r[0] ?? '');
  if (!pk.length) throw new Error(`${table} has no primary key, so one row can't be picked out safely.`);
  return pk.map((k) => {
    const v = row[columns.indexOf(k)];
    if (v == null) throw new Error(`The result needs the primary key (${pk.join(', ')}) to edit.`);
    return [k, v];
  });
}

export async function runUpdate(sql: string) {
  const p = await api.runQuery(sql, 0);
  if (!p.grid.affected) throw new Error('No row was changed. It may have been edited or deleted since it was loaded.');
}
