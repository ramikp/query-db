import { expect, test } from 'bun:test';
import { ago, bytes, duration, dayLabel, fileName, fileTitle, parseUrl, repairedName, tagColor, uptime } from './kinds';

test('file names from either kind of path', () => {
  expect(fileName('C:\\Users\\me\\chinook.db')).toBe('chinook.db');
  expect(fileName('/home/me/app.sqlite')).toBe('app.sqlite');
  expect(fileTitle('C:\\Users\\me\\chinook.db')).toBe('chinook');
});

test('repairedName fixes only names that are the whole path', () => {
  const db = 'C:\\Users\\me\\Downloads\\chinook.db';
  expect(repairedName({ driver: 'sqlite', name: 'C:\\Users\\me\\Downloads\\chinook', database: db })).toBe('chinook');
  expect(repairedName({ driver: 'sqlite', name: 'chinook', database: db })).toBeNull(); // already fine
  expect(repairedName({ driver: 'sqlite', name: 'Music store', database: db })).toBeNull(); // chosen by you
  expect(repairedName({ driver: 'postgres', name: 'a/b', database: 'a/b.c' })).toBeNull();
});

test('postgres URL with encoded password', () => {
  expect(parseUrl('postgres://app:p%40ss@db.example.com:6543/shop?sslmode=require')).toEqual({
    kind: 'PostgreSQL', name: 'shop', host: 'db.example.com', port: '6543', user: 'app', password: 'p@ss', database: 'shop', srv: false,
  });
});

test('hosted services are detected from the host', () => {
  expect(parseUrl('postgresql://postgres:x@aws-0-ap-south-1.pooler.supabase.com:5432/postgres')?.kind).toBe('Supabase');
  expect(parseUrl('postgres://u:x@ep-cool-123.ap-southeast-1.aws.neon.tech/neondb')?.kind).toBe('Neon');
  expect(parseUrl('mysql://u:x@aws.connect.psdb.cloud/app')?.kind).toBe('PlanetScale');
});

test('mysql without database names the connection after the host', () => {
  expect(parseUrl('mysql://root@localhost')).toMatchObject({ kind: 'MySQL', name: 'localhost', port: '', database: '' });
});

test('neo4j urls', () => {
  expect(parseUrl('neo4j+s://neo4j:pw@abc.databases.neo4j.io')).toMatchObject({ kind: 'Neo4j', host: 'abc.databases.neo4j.io', srv: true });
  expect(parseUrl('bolt://localhost:7687')).toMatchObject({ kind: 'Neo4j', port: '7687', srv: false });
});

test('sqlite forms', () => {
  expect(parseUrl('~/data/sales.CSV')).toMatchObject({ kind: 'CSV / Parquet files', name: 'sales' });
  expect(parseUrl('/tmp/events.parquet')).toMatchObject({ kind: 'CSV / Parquet files', database: '/tmp/events.parquet' });
  expect(parseUrl('sqlite:///Users/me/notes.sqlite')).toMatchObject({ kind: 'SQLite', name: 'notes', database: '/Users/me/notes.sqlite' });
  expect(parseUrl('~/data/app.db')).toMatchObject({ kind: 'SQLite', name: 'app', database: '~/data/app.db' });
  expect(parseUrl('C:\\Users\\me\\shop.sqlite')).toMatchObject({ kind: 'SQLite', name: 'shop' });
});

test('mongodb and mongodb+srv (Atlas)', () => {
  expect(parseUrl('mongodb://admin:p%40ss@localhost:27017/shop')).toEqual({
    kind: 'MongoDB', name: 'shop', host: 'localhost', port: '27017', user: 'admin', password: 'p@ss', database: 'shop', srv: false,
  });
  expect(parseUrl('mongodb+srv://app:x@cluster0.ab1cd.mongodb.net/?retryWrites=true&w=majority')).toMatchObject({
    kind: 'MongoDB', host: 'cluster0.ab1cd.mongodb.net', port: '', database: '', name: 'cluster0', srv: true,
  });
});

test('rejects what it does not understand', () => {
  expect(parseUrl('')).toBeNull();
  expect(parseUrl('hello')).toBeNull();
  expect(parseUrl('cassandra://localhost:9042')).toBeNull();
});

test('reads SQL Server URLs', () => {
  expect(parseUrl('sqlserver://sa:pw@db.local:1433/shop')).toMatchObject({ kind: 'SQL Server', host: 'db.local', port: '1433', user: 'sa', database: 'shop' });
  expect(parseUrl('sqlserver://me@x:pw@acme.database.windows.net/app')?.kind).toBe('Azure SQL');
});

test('reads Firebird URLs', () => {
  expect(parseUrl('firebird://SYSDBA:pw@db.local:3050/employee')).toMatchObject({ kind: 'Firebird', host: 'db.local', port: '3050', user: 'SYSDBA', database: 'employee' });
  expect(parseUrl('firebird://u:p@db.local//var/lib/firebird/data/x.fdb')?.database).toBe('/var/lib/firebird/data/x.fdb');
});

test('reads HANA URLs', () => {
  expect(parseUrl('hdbsql://SYSTEM:pw@hana.local:30015')).toMatchObject({ kind: 'SAP HANA', host: 'hana.local', port: '30015', user: 'SYSTEM', srv: false });
  expect(parseUrl('hdbsqls://u:p@abc.hana.prod.cloud.sap:443')?.srv).toBe(true);
});

test('reads Db2 URLs', () => {
  expect(parseUrl('db2://db2inst1:pw@db.local:50000/SAMPLE')).toMatchObject({ kind: 'IBM Db2', host: 'db.local', port: '50000', user: 'db2inst1', database: 'SAMPLE' });
});

test('reads Oracle URLs', () => {
  expect(parseUrl('oracle://system:pw@db.local:1521/FREEPDB1')).toMatchObject({ kind: 'Oracle', host: 'db.local', port: '1521', user: 'system', database: 'FREEPDB1' });
});

test('reads redis URLs', () => {
  expect(parseUrl('redis://default:pw@cache.local:6380/2')).toMatchObject({ kind: 'Redis', host: 'cache.local', port: '6380', user: 'default', password: 'pw', database: '2', srv: false });
  expect(parseUrl('rediss://cache.local')?.srv).toBe(true);
});

test('ago', () => {
  const now = 1_000_000_000;
  expect(ago(null, now)).toBe('Never');
  expect(ago(now - 30, now)).toBe('Just now');
  expect(ago(now - 120, now)).toBe('2 min ago');
  expect(ago(now - 3600, now)).toBe('1 h ago');
  expect(ago(now - 86400 * 1.5, now)).toBe('Yesterday');
  expect(ago(now - 86400 * 3, now)).toBe('3 days ago');
  expect(ago(now - 86400 * 8, now)).toBe('Last week');
  expect(ago(now - 86400 * 15, now)).toBe('2 weeks ago');
  expect(ago(now - 86400 * 40, now)).toBe('Last month');
});

test('tagColor: defaults fixed, custom tags stable', () => {
  expect(tagColor('PROD')).toBe('#dc2626');
  expect(tagColor('ANALYTICS')).toBe(tagColor('ANALYTICS'));
});

test('dayLabel', () => {
  const now = new Date(2026, 10, 27, 15, 0); // Fri 27 Nov 2026
  const at = (y: number, m: number, d: number, h = 9) => new Date(y, m, d, h).getTime() / 1000;
  expect(dayLabel(at(2026, 10, 27, 1), now)).toBe('Today');
  expect(dayLabel(at(2026, 10, 26, 23), now)).toBe('Yesterday');
  expect(dayLabel(at(2026, 10, 25), now)).toBe('25-11-2026');
  expect(dayLabel(at(2025, 0, 5), now)).toBe('05-01-2025');
});

test('bytes and uptime', () => {
  expect(bytes(512)).toBe('512 B');
  expect(bytes(1536)).toBe('1.5 KB');
  expect(bytes(13 * 1024 * 1024)).toBe('13 MB');
  expect(uptime(3 * 86400 + 4 * 3600 + 59)).toBe('3 d 4 h');
  expect(uptime(5 * 3600 + 12 * 60)).toBe('5 h 12 min');
  expect(uptime(480)).toBe('8 min');
});

test('duration reads in ms, s, m or h', () => {
  expect(duration(850)).toBe('850 ms');
  expect(duration(3904)).toBe('3.9 s');
  expect(duration(12000)).toBe('12 s');
  expect(duration(65000)).toBe('1 m 5 s');
  expect(duration(3725000)).toBe('1 h 2 m');
});
