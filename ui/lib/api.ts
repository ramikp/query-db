// Typed wrappers around the Rust commands in core/src/commands.rs and window.rs.
import { invoke as tauriInvoke, type InvokeArgs } from '@tauri-apps/api/core';

/** False in a plain browser (e.g. the Vite preview at localhost:1420): there is no Rust backend there. */
export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const DESKTOP_ONLY = 'This needs the QueryDB desktop app (bun tauri dev). The browser preview only shows the screens.';

async function invoke<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  if (!isDesktop) throw new Error(DESKTOP_ONLY);
  return tauriInvoke<T>(cmd, args);
}

export type Driver = 'postgres' | 'mysql' | 'sqlite' | 'mongodb' | 'neo4j' | 'opensearch' | 'druid' | 'clickhouse' | 'trino' | 'turso' | 'd1' | 'databricks' | 'snowflake' | 'redis' | 'duckdb' | 'mssql' | 'oracle' | 'db2' | 'hana' | 'firebird';
export type Env = string; // a tag: LOCAL / DEV / STAGING / PROD or one the user made

export interface Conn {
  id: string;
  name: string;
  driver: Driver;
  kind: string;
  tags: Env[]; // LOCAL / DEV / STAGING / PROD and/or the user's own
  folder?: string; // optional group on the start screen
  host: string;
  port: string;
  user: string;
  database: string; // file path for SQLite
  srv?: boolean; // MongoDB: mongodb+srv:// (DNS seed list, e.g. Atlas). Neo4j: neo4j+s:// (TLS). OpenSearch, Druid, ClickHouse, Trino: https
  tls?: '' | 'custom' | 'insecure'; // HTTP drivers over https: system CA (default), a custom CA file, or any certificate
  ca_cert?: string; // PEM file path for tls = 'custom'
  last_used?: number | null; // unix seconds of the last successful open (set by Rust)
}

export interface Grid {
  columns: string[];
  rows: (string | null)[][];
  affected: number;
}

export interface AiMessage {
  content: string | null;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
}

export interface Page {
  grid: Grid;
  total: string | null;
  ms: number;
}

/** `password`: null keeps the stored one (edit mode). */
export const api = {
  /** Animated resize: fill the screen's visible area, or w × h centred. */
  listConnections: () => (isDesktop ? invoke<Conn[]>('list_connections') : Promise.resolve([] as Conn[])), // preview: none saved
  saveConnection: (conn: Conn, password: string | null) => invoke<Conn>('save_connection', { conn, password }),
  deleteConnection: (id: string) => invoke<void>('delete_connection', { id }),
  testConnection: (conn: Conn, password: string | null) => invoke<number>('test_connection', { conn, password }),
  /** Opens it (or, if it's already open, just switches to it) and makes it the one the other calls use. */
  openConnection: (id: string) => invoke<Conn>('open_connection', { id }),
  /** Disconnects an open connection. */
  closeConnection: (id: string) => invoke<void>('close_connection', { id }),
  objects: () => invoke<Grid>('objects'),
  structure: (table: string) => invoke<Grid>('structure', { table }),
  indexes: (table: string) => invoke<Grid>('indexes', { table }),
  ddl: (table: string) => invoke<string>('ddl', { table }),
  /** The database in use and the others on the server (SQLite: none). */
  databases: () => invoke<{ current: string | null; all: string[] }>('databases'),
  useDatabase: (name: string) => invoke<void>('use_database', { name }),
  /** Postgres schemas (others: none). */
  schemas: () => invoke<{ current: string | null; all: string[] }>('schemas'),
  useSchema: (name: string) => invoke<void>('use_schema', { name }),
  /** Reconnects read-only (enforced by the database; MongoDB write commands refused) or writable. */
  setReadOnly: (on: boolean) => invoke<void>('set_read_only', { on }),
  /** size in bytes, uptime in seconds, tls: this session's protocol (TLSv1.3…) or 'off'; null where the server won't say. */
  serverInfo: () => invoke<{ version: string | null; size: string | null; uptime: string | null; tls: string | null; read_only: boolean }>('server_info'),
  /** `total` comes with the first page (offset 0) only. */
  tableData: (table: string, limit: number, offset: number) => invoke<Page>('table_data', { table, limit, offset }),
  /** `limit`: rows to bring back, 0 = all; `total` is set when the result had more. */
  runQuery: (sql: string, limit: number, run?: string) => invoke<Page>('run_query', { sql, limit, run }),
  setLimits: (querySecs: number, keepAlive: boolean, estimateOver: number, geomWkt: boolean) => invoke<void>('set_limits', { querySecs, keepAlive, estimateOver, geomWkt }),
  cancelQuery: (run: string) => invoke<void>('cancel_query', { run }),
  /** The AI panel: OpenAI-compatible server at `url`. An empty key removes the stored one. */
  aiSetKey: (url: string, key: string) => invoke<void>('ai_set_key', { url, key }),
  /** The server's model names; an empty key uses the saved one. */
  aiModels: (url: string, key: string) => invoke<string[]>('ai_models', { url, key }),
  /** The model's next message: text, or tool calls to run (`tools`: OpenAI-style definitions). `agent`: sent as the x-agent-id header. */
  aiChat: (url: string, model: string, messages: object[], tools?: object[], agent?: string) => invoke<AiMessage>('ai_chat', { url, model, messages, tools, agent }),
  /** Saved history and chats, encrypted on disk (see store.ts). */
  storeAll: () => invoke<Record<string, string>>('store_all'),
  storeSet: (key: string, value: string) => invoke<void>('store_set', { key, value }),
  storeRemove: (key: string, prefix: boolean) => invoke<void>('store_remove', { key, prefix }),
  saveText: (path: string, text: string) => invoke<void>('save_text', { path, text }),
  saveBytes: (path: string, data: Uint8Array) => invoke<void>('save_bytes', { path, data: Array.from(data) }),
};

export const errMsg = (e: unknown): string =>
  e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e);

/** CSV (RFC 4180, CRLF) with a header row; NULL becomes an empty field. Starts with a BOM so Excel reads UTF-8. */
export function toCsv(grid: Grid): string {
  const cell = (v: string | null) => (v == null ? '' : /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return '﻿' + [grid.columns, ...grid.rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
