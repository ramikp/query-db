// Small view preferences, kept on this machine (localStorage).

const ROW_NUMBERS = 'querydb.rowNumbers';
const HIDDEN = 'querydb.hiddenColumns';

function load<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '') ?? fallback;
  } catch {
    return fallback;
  }
}

export const prefs = $state({
  rowNumbers: localStorage.getItem(ROW_NUMBERS) === '1', // the grid's numbered first column; off by default
  hidden: load<Record<string, string[]>>(HIDDEN, {}), // "<connection id>/<table>" → its hidden columns
  pageSize: 200, // rows per page when browsing a table (set below from what was saved)
});

export function toggleRowNumbers() {
  prefs.rowNumbers = !prefs.rowNumbers;
  localStorage.setItem(ROW_NUMBERS, prefs.rowNumbers ? '1' : '0');
}

const hiddenKey = (conn: string, table: string) => `${conn}/${table}`;

/** The columns hidden in this table's Data view. */
export const hiddenColumns = (conn: string, table: string): string[] => prefs.hidden[hiddenKey(conn, table)] ?? [];

export function setHiddenColumns(conn: string, table: string, cols: string[]) {
  const key = hiddenKey(conn, table);
  if (cols.length) prefs.hidden[key] = cols;
  else delete prefs.hidden[key];
  localStorage.setItem(HIDDEN, JSON.stringify(prefs.hidden));
}

const PAGE_SIZE = 'querydb.pageSize';
export const PAGE_SIZES = [50, 100, 200, 500, 1000];
prefs.pageSize = PAGE_SIZES.includes(+(localStorage.getItem(PAGE_SIZE) ?? '')) ? +localStorage.getItem(PAGE_SIZE)! : 200;

export function setPageSize(n: number) {
  prefs.pageSize = n;
  localStorage.setItem(PAGE_SIZE, String(n));
}
