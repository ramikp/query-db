import type { Conn, Driver, Env } from './api';
import {
  siApachecassandra, siApachedruid, siApacheparquet, siClickhouse, siCloudflare, siCockroachlabs, siCouchbase, siDatabricks, siDuckdb,
  siElasticsearch, siGooglebigquery, siGooglecloud, siH2database, siMariadb, siMongodb, siMysql, siNeo4j, siNeon,
  siOpensearch, siPlanetscale, siPostgresql, siRedis, siSap, siScylladb, siSnowflake, siSqlite, siSupabase, siTidb,
  siTrino, siTurso,
  type SimpleIcon,
} from 'simple-icons';

// One base colour per tint; Badge mixes it with the theme for background and text.
export const TINT = {
  blue: '#2563eb', green: '#16a34a', orange: '#ea580c', red: '#dc2626',
  purple: '#7c3aed', teal: '#0d9488', gray: '#71717a', yellow: '#ca8a04', pink: '#db2777',
} as const;

/** Drivers that open a local file instead of connecting to a server. */
export const isFile = (driver: string): boolean => driver === 'sqlite' || driver === 'duckdb';

/** Drivers that connect over http(s). */
export const HTTP_DRIVERS: string[] = ['opensearch', 'druid', 'clickhouse', 'trino', 'turso', 'd1', 'databricks', 'snowflake'];
/** Hosted services: always https, no port, and the password is an API token. What each asks for in the host, database and user fields. */
export const TOKEN_HOSTS: Record<string, { host: string; db: string; user: string }> = {
  turso: { host: 'my-db-org.turso.io', db: '', user: '' },
  d1: { host: 'Cloudflare account id', db: 'D1 database id', user: '' },
  databricks: { host: 'dbc-1234.cloud.databricks.com', db: 'catalog.schema', user: 'SQL warehouse id' },
  snowflake: { host: 'org-account.snowflakecomputing.com', db: 'DATABASE.SCHEMA', user: '' },
};

export const CATEGORIES = ['Relational', 'Analytics', 'NoSQL & search', 'Serverless', 'Cloud', 'Embedded & files'] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * `driver`: how QueryDB connects. Kinds without one are listed (so people see what's planned) but can't be picked yet.
 * `logo`: official brand mark (Simple Icons, CC0); kinds without one show `abbr` on a tint.
 * `img`: a full-colour logo from public/ for brands Simple Icons doesn't have.
 * `sub`: shown under the name when there's no default port (e.g. "AWS account").
 */
export interface Kind {
  label: string; abbr: string; tint: keyof typeof TINT; cat: Category;
  driver?: Driver; logo?: SimpleIcon; img?: string; port?: number; user?: string; sub?: string;
}

const K = (label: string, abbr: string, tint: keyof typeof TINT, cat: Category, more: Partial<Kind> = {}): Kind =>
  ({ label, abbr, tint, cat, ...more });

/** Every database in the picker, in display order. */
export const KINDS: Kind[] = [
  K('PostgreSQL', 'PG', 'blue', 'Relational', { driver: 'postgres', logo: siPostgresql, port: 5432, user: 'postgres' }),
  K('MySQL', 'MY', 'orange', 'Relational', { driver: 'mysql', logo: siMysql, port: 3306, user: 'root' }),
  K('MariaDB', 'MA', 'teal', 'Relational', { driver: 'mysql', logo: siMariadb, port: 3306, user: 'root' }),
  K('SQL Server', 'MS', 'gray', 'Relational', { driver: 'mssql', port: 1433, user: 'sa' }),
  K('Oracle', 'OR', 'red', 'Relational', { driver: 'oracle', port: 1521, user: 'system' }),
  K('CockroachDB', 'CR', 'purple', 'Relational', { driver: 'postgres', logo: siCockroachlabs, port: 26257, user: 'root' }),
  K('IBM Db2', 'D2', 'blue', 'Relational', { driver: 'db2', port: 50000, user: 'db2inst1' }),
  K('TiDB', 'TI', 'red', 'Relational', { driver: 'mysql', logo: siTidb, port: 4000, user: 'root' }),
  K('YugabyteDB', 'YB', 'orange', 'Relational', { driver: 'postgres', port: 5433, user: 'yugabyte' }),
  K('Firebird', 'FB', 'orange', 'Relational', { driver: 'firebird', port: 3050, user: 'SYSDBA' }),
  K('SAP HANA', 'HA', 'blue', 'Relational', { driver: 'hana', logo: siSap, port: 30015, user: 'SYSTEM' }),

  K('ClickHouse', 'CH', 'yellow', 'Analytics', { driver: 'clickhouse', logo: siClickhouse, port: 8123, user: 'default' }),
  K('Snowflake', 'SF', 'teal', 'Analytics', { driver: 'snowflake', logo: siSnowflake, port: 443 }),
  K('BigQuery', 'BQ', 'blue', 'Serverless', { logo: siGooglebigquery, sub: 'Google Cloud project' }),
  K('Amazon Redshift', 'RS', 'blue', 'Analytics', { driver: 'postgres', img: '/logos/redshift.png', port: 5439, user: 'awsuser' }),
  K('Databricks SQL', 'DB', 'red', 'Analytics', { driver: 'databricks', logo: siDatabricks, port: 443 }),
  K('Trino', 'TR', 'pink', 'Analytics', { driver: 'trino', logo: siTrino, port: 8080 }),
  K('Amazon Athena', 'AT', 'orange', 'Serverless', { sub: 'AWS account' }),
  K('Apache Druid', 'DR', 'pink', 'Analytics', { driver: 'druid', logo: siApachedruid, port: 8888 }),
  K('Vertica', 'VT', 'gray', 'Analytics', { port: 5433 }),

  K('MongoDB', 'MG', 'green', 'NoSQL & search', { driver: 'mongodb', logo: siMongodb, port: 27017 }),
  K('Redis', 'RD', 'red', 'NoSQL & search', { driver: 'redis', logo: siRedis, port: 6379 }),
  K('Valkey', 'VK', 'purple', 'NoSQL & search', { driver: 'redis', port: 6379 }),
  K('Apache Cassandra', 'CA', 'teal', 'NoSQL & search', { logo: siApachecassandra, port: 9042 }),
  K('ScyllaDB', 'SC', 'purple', 'NoSQL & search', { logo: siScylladb, port: 9042 }),
  K('DynamoDB', 'DY', 'blue', 'Serverless', { sub: 'AWS account' }),
  K('Elasticsearch', 'ES', 'yellow', 'NoSQL & search', { driver: 'opensearch', logo: siElasticsearch, port: 9200 }),
  K('OpenSearch', 'OS', 'blue', 'NoSQL & search', { driver: 'opensearch', logo: siOpensearch, port: 9200 }),
  K('Neo4j', 'N4', 'teal', 'NoSQL & search', { driver: 'neo4j', logo: siNeo4j, port: 7687, user: 'neo4j' }),
  K('Couchbase', 'CB', 'red', 'NoSQL & search', { logo: siCouchbase, port: 11210 }),

  K('Supabase', 'SB', 'green', 'Cloud', { driver: 'postgres', logo: siSupabase, port: 6543, user: 'postgres' }),
  K('Neon', 'NE', 'teal', 'Serverless', { driver: 'postgres', logo: siNeon, port: 5432 }),
  K('PlanetScale', 'PS', 'gray', 'Serverless', { driver: 'mysql', logo: siPlanetscale, port: 3306 }),
  K('Turso (libSQL)', 'TU', 'teal', 'Serverless', { driver: 'turso', logo: siTurso, port: 443 }),
  K('Cloudflare D1', 'D1', 'orange', 'Serverless', { driver: 'd1', logo: siCloudflare, port: 443 }),
  K('Amazon Aurora', 'AU', 'orange', 'Cloud', { driver: 'postgres', port: 5432, user: 'postgres' }),
  K('Azure SQL', 'AZ', 'blue', 'Cloud', { driver: 'mssql', port: 1433 }),
  K('Google Cloud SQL', 'GC', 'blue', 'Cloud', { driver: 'postgres', logo: siGooglecloud, port: 5432, user: 'postgres' }),

  K('SQLite', 'SL', 'purple', 'Embedded & files', { driver: 'sqlite', logo: siSqlite, sub: 'Local file' }),
  K('DuckDB', 'DK', 'yellow', 'Embedded & files', { driver: 'duckdb', logo: siDuckdb, sub: 'Local file' }),
  K('H2', 'H2', 'gray', 'Embedded & files', { logo: siH2database, sub: 'Local file' }),
  K('CSV / Parquet files', 'FL', 'gray', 'Embedded & files', { driver: 'sqlite', logo: siApacheparquet, sub: 'Local folder or file' }),
];

/** Default tags; users can add their own (lib/tags.svelte.ts). */
export const ENVS: Env[] = ['LOCAL', 'DEV', 'STAGING', 'PROD'];
const ENV_TINT: Record<string, string> = { LOCAL: TINT.green, DEV: TINT.blue, STAGING: TINT.orange, PROD: TINT.red };

/** Base colour for a tag: fixed for the defaults, otherwise picked from the name so it stays the same. */
export function tagColor(tag: string): string {
  if (ENV_TINT[tag]) return ENV_TINT[tag];
  const tints = Object.values(TINT);
  let h = 0;
  for (const ch of tag) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return tints[h % tints.length];
}

export const kindOf = (label: string): Kind => KINDS.find((k) => k.label === label) ?? KINDS[0];

/** Brand colour: the logo's, else the kind's tint. */
export const kindColor = (k: Kind): string => (k.logo ? `#${k.logo.hex}` : TINT[k.tint]);

/** Server part of the address (SRV: a DNS seed list, so no port). Not for SQLite. */
/** The host alone, for the connection lists (the port is in the details and the URL). */
export const hostOf = (c: Conn): string => c.host || 'localhost';
export const hostPort = (c: Conn): string => (c.srv && c.driver === 'mongodb') || TOKEN_HOSTS[c.driver] ? c.host : `${c.host || 'localhost'}:${c.port || kindOf(c.kind).port}`;

/** Last part of a file path, for either separator (Windows paths from the file picker use \). */
export const fileName = (path: string): string => path.split(/[\\/]/).pop() || path;

/** A SQLite file's name for a connection: the file name without its extension (chinook.db → chinook). */
export const fileTitle = (path: string): string => fileName(path).replace(/\.[^.]+$/, '') || fileName(path);

const DATA_FILE = /\.(csv|tsv|parquet)$/i;
/** Which tile a local file belongs to. */
export const fileKind = (path: string): string => (DATA_FILE.test(path) ? 'CSV / Parquet files' : /\.(duckdb|ddb)$/i.test(path) ? 'DuckDB' : 'SQLite');

/**
 * The better name for a SQLite connection that "Open file" named after its whole path (before Windows paths
 * were split on \), or null when its name is fine. Only that exact old name is changed: a name you chose stays.
 */
export const repairedName = (c: { driver: string; name: string; database: string }): string | null =>
  c.driver === 'sqlite' && /[\\/]/.test(c.name) && c.name === c.database.replace(/\.[^.\\/]+$/, '') ? fileTitle(c.database) : null;

/** Short address shown on cards and in the toolbar. */
export const address = (c: Conn): string =>
  isFile(c.driver) ? c.database : `${hostPort(c)}${c.database ? '/' + c.database : ''}`;

/** The pasted-URL example for a database, or null where parseUrl can't read its URLs (so the box is left out). */
export function urlExample(k: Kind): string | null {
  const p = k.port ? `:${k.port}` : '';
  switch (k.driver) {
    case 'sqlite': return k.label === 'SQLite' ? '~/data/app.sqlite' : '~/data/exports';
    case 'duckdb': return '~/data/analytics.duckdb';
    case 'postgres': return `postgres://${k.user || 'user'}:pass@host${p}/db`;
    case 'mysql': return `${k.label === 'MariaDB' ? 'mariadb' : 'mysql'}://${k.user || 'user'}:pass@host${p}/db`;
    case 'mongodb': return 'mongodb+srv://user:pass@cluster0.ab1cd.mongodb.net/db';
    case 'neo4j': return `neo4j+s://${k.user || 'neo4j'}:pass@host${p}`;
    case 'firebird': return `firebird://${k.user || 'SYSDBA'}:pass@host${p}/employee`;
    case 'hana': return `hdbsql://${k.user || 'user'}:pass@host${p}`;
    case 'db2': return `db2://${k.user || 'user'}:pass@host${p}/database`;
    case 'oracle': return `oracle://${k.user || 'user'}:pass@host${p}/service`;
    case 'mssql': return `sqlserver://${k.user || 'user'}:pass@host${p}/db`;
    case 'redis': return `redis://user:pass@host${p}/0`;
    default: return null;
  }
}

export interface Prefill {
  kind: string;
  name: string;
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
  srv: boolean; // mongodb+srv://
}

// Hosted services detected from the URL host, so the right tile is picked.
const HOSTED: [RegExp, string][] = [
  [/supabase\.(co|com)$/, 'Supabase'],
  [/neon\.tech$/, 'Neon'],
  [/psdb\.cloud$/, 'PlanetScale'],
  [/tidbcloud\.com$/, 'TiDB'],
  [/cockroachlabs\.cloud$/, 'CockroachDB'],
  [/rds\.amazonaws\.com$/, 'Amazon Aurora'],
  [/database\.windows\.net$/, 'Azure SQL'],
];
const SCHEMES: Record<string, string> = {
  postgres: 'PostgreSQL', postgresql: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB', mongodb: 'MongoDB', 'mongodb+srv': 'MongoDB',
  redis: 'Redis', rediss: 'Redis', sqlserver: 'SQL Server', mssql: 'SQL Server', oracle: 'Oracle', db2: 'IBM Db2', firebird: 'Firebird', hdbsql: 'SAP HANA', hdbsqls: 'SAP HANA',
  neo4j: 'Neo4j', 'neo4j+s': 'Neo4j', bolt: 'Neo4j', 'bolt+s': 'Neo4j',
};

/**
 * Turns a pasted connection URL (postgres://user:pass@host:5432/db, mysql://…, mongodb[+srv]://…, neo4j[+s]:// or bolt[+s]://…, sqlite:/path, or a .sqlite/.db/.csv/.tsv/.parquet path)
 * into form fields. Returns null if it isn't one we understand.
 * ponytail: query parameters (sslmode=…) are ignored; the drivers already prefer TLS.
 */
export function parseUrl(raw: string): Prefill | null {
  const s = raw.trim();
  if (!s) return null;
  const empty = { host: '', port: '', user: '', password: '', srv: false };
  if (/^sqlite:/i.test(s) || (!s.includes('://') && (/\.(sqlite3?|db|db3|duckdb|ddb)$/i.test(s) || DATA_FILE.test(s)))) {
    const database = s.replace(/^sqlite:(\/\/)?/i, '');
    return { kind: fileKind(database), name: fileTitle(database), database, ...empty };
  }
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const proto = u.protocol.slice(0, -1).toLowerCase();
  const scheme = SCHEMES[proto];
  if (!scheme || !u.hostname) return null;
  const kind = HOSTED.find(([re]) => re.test(u.hostname))?.[1] ?? scheme;
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  return {
    kind,
    name: database || u.hostname.split('.')[0],
    host: u.hostname,
    port: u.port,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database,
    srv: proto === 'mongodb+srv' || proto === 'rediss' || proto === 'hdbsqls' || (scheme === 'Neo4j' && proto.endsWith('+s')),
  };
}

/** "2 min ago", "Yesterday", "Last week"… for a unix-seconds timestamp; "Never" when unset. */
export function ago(secs: number | null | undefined, now = Date.now() / 1000): string {
  if (!secs) return 'Never';
  const m = Math.max(0, Math.floor((now - secs) / 60));
  const d = Math.floor(m / 1440);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ago`;
  if (d < 2) return 'Yesterday';
  if (d < 7) return `${d} days ago`;
  if (d < 14) return 'Last week';
  if (d < 30) return `${Math.floor(d / 7)} weeks ago`;
  if (d < 60) return 'Last month';
  return new Date(secs * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Address with its scheme, as shown on connection cards: postgres://localhost:5432/shop. */
export const url = (c: Conn): string =>
  isFile(c.driver) ? c.database : `${c.driver === 'mongodb' && c.srv ? 'mongodb+srv' : c.driver === 'neo4j' ? (c.srv ? 'neo4j+s' : 'bolt') : c.driver === 'redis' ? (c.srv ? 'rediss' : 'redis') : c.driver === 'mssql' ? 'sqlserver' : c.driver === 'hana' ? (c.srv ? 'hdbsqls' : 'hdbsql') : HTTP_DRIVERS.includes(c.driver) ? (c.srv || TOKEN_HOSTS[c.driver] ? 'https' : 'http') : c.driver}://${address(c)}`;

/** Day heading for a unix-seconds time: "Today", "Yesterday", else "26-11-2026" (DD-MM-YYYY, local time). */
export function dayLabel(secs: number, now = new Date()): string {
  const d = new Date(secs * 1000);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getDate())}-${p2(d.getMonth() + 1)}-${d.getFullYear()}`;
}

/** 1536 → "1.5 KB". */
export function bytes(n: number): string {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${i ? n.toFixed(n < 10 ? 1 : 0) : n} ${u[i]}`;
}

/** Seconds → "3 d 4 h", "5 h 12 min", "8 min". */
export function uptime(s: number): string {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

/** Run time: 850 → "850 ms", 3904 → "3.9 s", 65000 → "1 m 5 s", 3725000 → "1 h 2 m". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(Math.round(ms / 100) / 10).toString()} s`;
  const s = Math.round(ms / 1000);
  if (s < 3600) return `${Math.floor(s / 60)} m ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} m`;
}
