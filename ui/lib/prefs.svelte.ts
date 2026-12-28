// Small view preferences, kept on this machine (localStorage).
import { api, isDesktop } from './api';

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
  pageSize: 50, // rows per page when browsing a table (set below from what was saved)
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
prefs.pageSize = PAGE_SIZES.includes(+(localStorage.getItem(PAGE_SIZE) ?? '')) ? +localStorage.getItem(PAGE_SIZE)! : 50;

export function setPageSize(n: number) {
  prefs.pageSize = n;
  localStorage.setItem(PAGE_SIZE, String(n));
}

// Whether the AI assistant is on: its header button, panel and "Fix with AI".
const ASSISTANT = 'querydb.assistant';
export const assistant = $state({ on: localStorage.getItem(ASSISTANT) !== '0' });
export function setAssistant(on: boolean) {
  assistant.on = on;
  localStorage.setItem(ASSISTANT, on ? '1' : '0');
}

// Connections: how long a query may run (0: no limit) and whether open connections are pinged. The core applies both.
const TIMEOUT = 'querydb.queryTimeout';
const KEEP_ALIVE = 'querydb.keepAlive';
export const limits = $state({
  querySecs: Math.max(0, Math.floor(+(localStorage.getItem(TIMEOUT) ?? 300))) || 0,
  keepAlive: localStorage.getItem(KEEP_ALIVE) !== '0',
});

function sendLimits() {
  if (isDesktop) api.setLimits(limits.querySecs, limits.keepAlive, general.estimateOn ? general.estimateRows : 0, general.geomWkt).catch(() => {});
}

export function setQuerySecs(n: number) {
  limits.querySecs = Number.isFinite(n) ? Math.min(86_400, Math.max(0, Math.floor(n))) : 300;
  localStorage.setItem(TIMEOUT, String(limits.querySecs));
  sendLimits();
}

export function setKeepAlive(on: boolean) {
  limits.keepAlive = on;
  localStorage.setItem(KEEP_ALIVE, on ? '1' : '0');
  sendLimits();
}

// General tab extras. All kept in localStorage; `resetGeneral` puts every one back.
export const ACCENTS: [string, string][] = [['default', ''], ['blue', '#0a84ff'], ['violet', '#8b5cf6'], ['green', '#22a55b'], ['orange', '#f08c1a'], ['rose', '#e5486b']];
export const general = $state({
  accent: localStorage.getItem('querydb.accent') ?? 'default',
  editorSize: Math.min(18, Math.max(11, +(localStorage.getItem('querydb.editorSize') ?? 13.5) || 13.5)),
  confirmDanger: localStorage.getItem('querydb.confirmDanger') !== '0', // on by default: it only ever adds a prompt
  checkUpdates: localStorage.getItem('querydb.checkUpdates') !== '0',
  reopenLast: localStorage.getItem('querydb.reopenLast') === '1',
  nullText: localStorage.getItem('querydb.nullText') ?? 'NULL',
  density: localStorage.getItem('querydb.density') ?? 'comfortable', // grid row height
  wrap: localStorage.getItem('querydb.wrap') === '1', // long values wrap instead of ending in …
  striped: localStorage.getItem('querydb.striped') !== '0',
  mono: localStorage.getItem('querydb.mono') === '1', // code font in cells
  defaultView: localStorage.getItem('querydb.defaultView') ?? 'data', // what opening a table shows first
  estimateOn: localStorage.getItem('querydb.estimateOn') === '1', // big tables: show the database's row-count estimate
  estimateRows: Math.max(1, +(localStorage.getItem('querydb.estimateRows') ?? 1_000_000) || 1_000_000),
  geomWkt: localStorage.getItem('querydb.geomWkt') !== '0', // PostGIS geometry as WKT text
  autoSave: localStorage.getItem('querydb.autoSave') !== '0', // keep query tabs between sessions
  upperKeywords: localStorage.getItem('querydb.upperKeywords') !== '0',
  autoClose: localStorage.getItem('querydb.autoClose') !== '0',
  suggest: localStorage.getItem('querydb.suggest') !== '0',
  completeKey: localStorage.getItem('querydb.completeKey') ?? 'both', // both | tab | enter
  paramsOn: localStorage.getItem('querydb.paramsOn') === '1',
  paramsInStrings: localStorage.getItem('querydb.paramsInStrings') === '1',
  paramFormat: localStorage.getItem('querydb.paramFormat') ?? 'colon',
  indentTabs: localStorage.getItem('querydb.indentTabs') === '1',
  indentSize: [2, 4, 8].includes(+(localStorage.getItem('querydb.indentSize') ?? 2)) ? +(localStorage.getItem('querydb.indentSize') ?? 2) : 2,
  autoHideScroll: localStorage.getItem('querydb.autoHideScroll') === '1', // scrollbars show only while pointing at the area
  exportPopup: localStorage.getItem('querydb.exportPopup') !== '0', // offer to show the file after an export
  copyAs: localStorage.getItem('querydb.copyAs') ?? 'tsv', // "Copy row" format
});
export const DENSITY: Record<string, number> = { compact: 27, comfortable: 33, spacious: 40 };
export const NULL_TEXTS = ['NULL', '∅', '—', ''];

export const isHex = (v: string) => /^#[0-9a-f]{6}$/i.test(v);
/** Text colour that reads on `hex`: white on dark fills, near-black on light ones. */
const onColor = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#111' : '#fff';
};

function applyLook() {
  const s = document.documentElement.style;
  const c = isHex(general.accent) ? general.accent : ACCENTS.find(([n]) => n === general.accent)?.[1];
  for (const k of ['--accent', '--accent-hover', '--accent-soft', '--accent-text', '--on-accent']) s.removeProperty(k);
  if (c) {
    s.setProperty('--accent', c);
    s.setProperty('--accent-hover', `color-mix(in srgb, ${c} 85%, black)`);
    s.setProperty('--accent-soft', `color-mix(in srgb, ${c} 16%, transparent)`);
    s.setProperty('--accent-text', c);
    s.setProperty('--on-accent', onColor(c));
  }
  s.setProperty('--editor-fs', `${general.editorSize}px`);
  s.setProperty('--tab-size', String(general.indentSize));
  s.setProperty('--grid-row', `${DENSITY[general.density] ?? 33}px`);
  s.setProperty('--stripe', general.striped ? 'var(--row-alt)' : 'transparent');
  document.documentElement.dataset.scroll = general.autoHideScroll ? 'auto' : 'always';
  document.documentElement.dataset.wrap = general.wrap ? '1' : '0';
  document.documentElement.dataset.mono = general.mono ? '1' : '0';
}
applyLook();
sendLimits();

export function setGeneral<K extends keyof typeof general>(key: K, v: (typeof general)[K]) {
  general[key] = v;
  localStorage.setItem(`querydb.${key}`, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  applyLook();
  sendLimits();
}

export function resetGeneral() {
  for (const k of ['accent', 'confirmDanger', 'checkUpdates', 'reopenLast']) localStorage.removeItem(`querydb.${k}`);
  Object.assign(general, { accent: 'default', confirmDanger: true, checkUpdates: true, reopenLast: false });
  applyLook();
}

/** Statements that can lose data in one go: DROP / TRUNCATE, or DELETE / UPDATE with no WHERE. */
export const isDangerous = (sql: string) => {
  const s = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').trim();
  return /^(drop|truncate)\b/i.test(s) || (/^(delete|update)\b/i.test(s) && !/\bwhere\b/i.test(s));
};

/** One grid row as text for the clipboard, in the chosen format. */
export function copyRow(cells: (string | null)[]): string {
  const v = cells.map((c) => c ?? general.nullText);
  if (general.copyAs === 'csv') return v.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',');
  if (general.copyAs === 'md') return `| ${v.map((c) => c.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`;
  return v.join('\t');
}
