use crate::Conn;
use futures_util::TryStreamExt;
use serde::Serialize;
use sqlx::{
    mysql::{MySqlConnectOptions, MySqlPoolOptions},
    postgres::{PgConnectOptions, PgPoolOptions},
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    Column, Either, Executor, Row,
};

// ponytail: one connection per database, so BEGIN/SET carry across runs like psql.
// The cost: a long query makes sidebar clicks wait. Add a second pool for browsing if that hurts.
#[derive(Clone)]
pub enum Db {
    Pg(sqlx::PgPool),
    My(sqlx::MySqlPool),
    Lite(sqlx::SqlitePool),
    /// Client plus the database being browsed. See mongo.rs.
    Mongo(mongodb::Client, String),
}

#[derive(Serialize, Default)]
pub struct Grid {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    pub affected: u64,
}

pub(crate) fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

// raw_sql uses the text protocol (simple query on Postgres), so every value decodes as text
// regardless of its column type. Bytes that are not UTF-8 are shown lossily.
fn cell<R: Row>(row: &R, i: usize) -> Option<String>
where
    usize: sqlx::ColumnIndex<R>,
    for<'r> Option<String>: sqlx::Decode<'r, R::Database>,
    for<'r> Option<Vec<u8>>: sqlx::Decode<'r, R::Database>,
{
    match row.try_get_unchecked::<Option<String>, _>(i) {
        Ok(v) => v,
        Err(_) => row
            .try_get_unchecked::<Option<Vec<u8>>, _>(i)
            .ok()
            .flatten()
            .map(|b| String::from_utf8_lossy(&b).into_owned()),
    }
}

// Runs one or more statements; keeps the last result set that returned rows, at most `$limit` of them,
// and evaluates to (grid, rows in that result set). Rows past the limit are read but not kept, so later statements still run.
// ponytail: an empty result set comes back without column names (the text protocol sends none).
macro_rules! run {
    ($pool:expr, $sql:expr, $limit:expr) => {{
        let mut g = Grid::default();
        let mut n = 0usize;
        let mut fresh = false;
        let mut s = sqlx::raw_sql($sql).fetch_many($pool);
        while let Some(item) = s.try_next().await.map_err(err)? {
            match item {
                Either::Left(r) => {
                    g.affected += r.rows_affected();
                    fresh = true;
                }
                Either::Right(row) => {
                    if fresh || g.columns.is_empty() {
                        g.columns = row.columns().iter().map(|c| c.name().to_string()).collect();
                        g.rows.clear();
                        n = 0;
                        fresh = false;
                    }
                    n += 1;
                    if g.rows.len() < $limit {
                        g.rows.push((0..row.len()).map(|i| cell(&row, i)).collect());
                    }
                }
            }
        }
        (g, n)
    }};
}

/// The first column of every row, NULLs skipped.
fn first(g: Grid) -> Vec<String> {
    g.rows.into_iter().filter_map(|r| r.into_iter().next().flatten()).collect()
}

pub(crate) fn port(p: &str, default: u16) -> u16 {
    p.trim().parse().unwrap_or(default)
}

/// How the open connection differs from the saved one: another database or schema, or read-only.
#[derive(Clone, Default)]
pub struct Opts {
    pub database: Option<String>,
    pub schema: Option<String>, // Postgres: first on the search path, so the sidebar and unqualified names use it
    pub read_only: bool,        // enforced by the database where it can; MongoDB is checked in lib.rs
}

impl Db {
    pub async fn connect(c: &Conn, pw: &str) -> Result<Db, String> {
        Self::connect_in(c, pw, &Opts::default()).await
    }

    pub async fn connect_in(c: &Conn, pw: &str, opts: &Opts) -> Result<Db, String> {
        let database = opts.database.as_deref().unwrap_or(&c.database);
        Ok(match c.driver.as_str() {
            "postgres" => {
                let mut o = PgConnectOptions::new()
                    .host(&c.host)
                    .port(port(&c.port, 5432))
                    .username(&c.user)
                    .password(pw)
                    .application_name("QueryDB");
                if !database.is_empty() {
                    o = o.database(database);
                }
                let mut set: Vec<(&str, String)> = Vec::new();
                if let Some(s) = &opts.schema {
                    // public stays on the path for shared functions and extensions
                    set.push(("search_path", format!("\"{}\",public", s.replace('"', "\"\""))));
                }
                if opts.read_only {
                    set.push(("default_transaction_read_only", "on".into()));
                }
                o = o.options(set);
                Db::Pg(PgPoolOptions::new().max_connections(1).connect_with(o).await.map_err(err)?)
            }
            "mysql" => {
                let mut o = MySqlConnectOptions::new()
                    .host(&c.host)
                    .port(port(&c.port, 3306))
                    .username(&c.user)
                    .password(pw);
                if !database.is_empty() {
                    o = o.database(database);
                }
                let mut pool = MySqlPoolOptions::new().max_connections(1);
                if opts.read_only {
                    pool = pool.after_connect(|conn, _| Box::pin(async move { conn.execute("SET SESSION TRANSACTION READ ONLY").await.map(|_| ()) }));
                }
                Db::My(pool.connect_with(o).await.map_err(err)?)
            }
            "sqlite" => {
                let path = match database.strip_prefix("~/") {
                    Some(rest) => format!("{}/{rest}", std::env::var("HOME").unwrap_or_default()),
                    None => database.to_string(),
                };
                let o = SqliteConnectOptions::new().filename(path).read_only(opts.read_only);
                Db::Lite(SqlitePoolOptions::new().max_connections(1).connect_with(o).await.map_err(err)?)
            }
            "mongodb" => {
                let (client, db) = crate::mongo::connect(c, pw).await?;
                Db::Mongo(client, db)
            }
            d => return Err(format!("Unsupported driver: {d}")),
        })
    }

    pub async fn close(&self) {
        match self {
            Db::Pg(p) => p.close().await,
            Db::My(p) => p.close().await,
            Db::Lite(p) => p.close().await,
            Db::Mongo(c, _) => c.clone().shutdown().await,
        }
    }

    pub async fn query(&self, sql: &str) -> Result<Grid, String> {
        Ok(self.query_limited(sql, usize::MAX).await?.0)
    }

    /// Like `query`, keeping at most `limit` rows; also returns how many rows the result had.
    pub async fn query_limited(&self, sql: &str, limit: usize) -> Result<(Grid, usize), String> {
        Ok(match self {
            Db::Pg(p) => run!(p, sql, limit),
            Db::My(p) => run!(p, sql, limit),
            Db::Lite(p) => run!(p, sql, limit),
            Db::Mongo(c, db) => {
                // ponytail: Mongo returns the whole first batch; trim it here
                let mut g = crate::mongo::command(c, db, sql).await?;
                let n = g.rows.len();
                g.rows.truncate(limit);
                (g, n)
            }
        })
    }

    /// A page of rows (or documents). The total count comes with the first page only (offset 0):
    /// later pages keep it, so scrolling doesn't re-count the table each time.
    pub async fn page(&self, table: &str, limit: u32, offset: u32) -> Result<(Grid, Option<String>), String> {
        if let Db::Mongo(c, db) = self {
            return crate::mongo::page(c, db, table, limit, offset).await;
        }
        let t = self.ident(table);
        let grid = self.query(&format!("SELECT * FROM {t} LIMIT {limit} OFFSET {offset}")).await?;
        let total = if offset == 0 { self.scalar(&format!("SELECT COUNT(*) FROM {t}")).await } else { None };
        Ok((grid, total))
    }

    /// Checks the connection works. MongoDB already pinged in connect.
    pub async fn ping(&self) -> Result<(), String> {
        match self {
            Db::Mongo(..) => Ok(()),
            _ => self.query("SELECT 1").await.map(|_| ()),
        }
    }

    pub fn ident(&self, name: &str) -> String {
        match self {
            Db::My(_) => format!("`{}`", name.replace('`', "``")),
            _ => format!("\"{}\"", name.replace('"', "\"\"")),
        }
    }

    fn literal(&self, s: &str) -> String {
        let s = s.replace('\'', "''");
        match self {
            Db::My(_) => format!("'{}'", s.replace('\\', "\\\\")),
            _ => format!("'{s}'"),
        }
    }

    /// Columns: name, kind (table | view | function | collection)
    pub async fn objects(&self) -> Result<Grid, String> {
        if let Db::Mongo(c, db) = self {
            return crate::mongo::objects(c, db).await;
        }
        self.query(match self {
            Db::Pg(_) => "SELECT table_name AS name, CASE table_type WHEN 'VIEW' THEN 'view' ELSE 'table' END AS kind \
                FROM information_schema.tables WHERE table_schema = current_schema() \
                UNION ALL SELECT DISTINCT routine_name, 'function' FROM information_schema.routines WHERE routine_schema = current_schema() \
                ORDER BY 1",
            Db::My(_) => "SELECT table_name AS name, CASE table_type WHEN 'VIEW' THEN 'view' ELSE 'table' END AS kind \
                FROM information_schema.tables WHERE table_schema = database() \
                UNION ALL SELECT routine_name, 'function' FROM information_schema.routines WHERE routine_schema = database() \
                ORDER BY 1",
            Db::Lite(_) => "SELECT name, type AS kind FROM sqlite_master \
                WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
            Db::Mongo(..) => unreachable!(),
        })
        .await
    }

    /// The database in use and the others on the server, for switching. SQLite has just its file: both empty.
    pub async fn databases(&self) -> Result<(Option<String>, Vec<String>), String> {
        Ok(match self {
            Db::Mongo(c, db) => (Some(db.clone()), c.list_database_names().await.map_err(err)?),
            Db::Pg(_) => (
                first(self.query("SELECT current_database()").await?).pop(),
                first(self.query("SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY 1").await?),
            ),
            Db::My(_) => (
                first(self.query("SELECT database()").await?).pop(),
                first(self.query("SELECT schema_name FROM information_schema.schemata ORDER BY 1").await?),
            ),
            Db::Lite(_) => (None, vec![]),
        })
    }

    async fn scalar(&self, sql: &str) -> Option<String> {
        self.query(sql).await.ok()?.rows.into_iter().next()?.into_iter().next()?
    }

    /// Version, size in bytes and uptime in seconds. Whatever the server won't say (no rights, SQLite uptime) is None.
    /// Version, size (bytes), uptime (seconds), and this session's TLS: the protocol (e.g. TLSv1.3), "off", or None
    /// where the server won't say (SQLite: a local file; MongoDB: lib.rs can't ask the driver).
    pub async fn info(&self) -> [Option<String>; 4] {
        match self {
            Db::Pg(_) => [
                self.scalar("SHOW server_version").await,
                self.scalar("SELECT pg_database_size(current_database())::text").await,
                self.scalar("SELECT extract(epoch FROM now() - pg_postmaster_start_time())::bigint::text").await,
                self.scalar("SELECT CASE WHEN ssl THEN version ELSE 'off' END FROM pg_stat_ssl WHERE pid = pg_backend_pid()").await,
            ],
            Db::My(_) => [
                self.scalar("SELECT VERSION()").await,
                self.scalar("SELECT CAST(SUM(data_length + index_length) AS CHAR) FROM information_schema.tables WHERE table_schema = database()").await,
                self.scalar("SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Uptime'").await,
                self.scalar("SELECT COALESCE(NULLIF(VARIABLE_VALUE, ''), 'off') FROM performance_schema.session_status WHERE VARIABLE_NAME = 'Ssl_version'").await,
            ],
            Db::Lite(_) => [
                self.scalar("SELECT sqlite_version()").await,
                self.scalar("SELECT CAST(page_count * page_size AS TEXT) FROM pragma_page_count(), pragma_page_size()").await,
                None,
                None,
            ],
            Db::Mongo(c, db) => {
                let [v, s, u] = crate::mongo::info(c, db).await;
                [v, s, u, None]
            }
        }
    }

    /// Postgres: the schema in use and the user-visible ones. Other databases have no schema switching: both empty.
    pub async fn schemas(&self) -> Result<(Option<String>, Vec<String>), String> {
        if !matches!(self, Db::Pg(_)) {
            return Ok((None, vec![]));
        }
        Ok((
            first(self.query("SELECT current_schema()").await?).pop(),
            first(self.query("SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' ORDER BY 1").await?),
        ))
    }

    /// Columns: name, columns, unique (YES / NO)
    pub async fn indexes(&self, table: &str) -> Result<Grid, String> {
        if let Db::Mongo(c, db) = self {
            return crate::mongo::indexes(c, db, table).await;
        }
        let t = self.literal(table);
        self.query(&match self {
            // ponytail: columns read from the index definition; expression indexes show the expression
            Db::Pg(_) => format!(
                "SELECT indexname AS name, substring(indexdef from '\\((.*)\\)') AS columns, \
                 CASE WHEN indexdef LIKE 'CREATE UNIQUE%' THEN 'YES' ELSE 'NO' END AS \"unique\" \
                 FROM pg_indexes WHERE schemaname = current_schema() AND tablename = {t} ORDER BY 1"
            ),
            Db::My(_) => format!(
                "SELECT index_name AS name, GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ', ') AS columns, \
                 IF(MIN(non_unique) = 0, 'YES', 'NO') AS `unique` FROM information_schema.statistics \
                 WHERE table_schema = database() AND table_name = {t} GROUP BY index_name ORDER BY index_name"
            ),
            Db::Lite(_) => format!(
                "SELECT il.name, (SELECT group_concat(ii.name, ', ') FROM pragma_index_info(il.name) ii) AS columns, \
                 CASE il.\"unique\" WHEN 1 THEN 'YES' ELSE 'NO' END AS \"unique\" FROM pragma_index_list({t}) il ORDER BY 1"
            ),
            Db::Mongo(..) => unreachable!(),
        })
        .await
    }

    /// Columns: name, type, nullable, default, key
    pub async fn structure(&self, table: &str) -> Result<Grid, String> {
        if let Db::Mongo(c, db) = self {
            return crate::mongo::structure(c, db, table).await;
        }
        let t = self.literal(table);
        self.query(&match self {
            Db::Pg(_) => format!(
                "SELECT c.column_name AS name, c.udt_name AS type, c.is_nullable AS nullable, c.column_default AS \"default\", \
                 (SELECT string_agg(tc.constraint_type, ', ') FROM information_schema.key_column_usage k \
                  JOIN information_schema.table_constraints tc ON tc.constraint_name = k.constraint_name AND tc.table_schema = k.table_schema \
                  WHERE k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = c.column_name) AS key \
                 FROM information_schema.columns c WHERE c.table_schema = current_schema() AND c.table_name = {t} ORDER BY c.ordinal_position"
            ),
            Db::My(_) => format!(
                "SELECT column_name AS name, column_type AS type, is_nullable AS nullable, column_default AS `default`, column_key AS `key` \
                 FROM information_schema.columns WHERE table_schema = database() AND table_name = {t} ORDER BY ordinal_position"
            ),
            Db::Lite(_) => format!(
                "SELECT name, type, CASE \"notnull\" WHEN 1 THEN 'NO' ELSE 'YES' END AS nullable, dflt_value AS \"default\", \
                 CASE WHEN pk > 0 THEN 'PRIMARY KEY' ELSE '' END AS key FROM pragma_table_info({t})"
            ),
            Db::Mongo(..) => unreachable!(),
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn(driver: &str, database: String) -> Conn {
        Conn { id: "t".into(), name: "t".into(), driver: driver.into(), kind: String::new(), tags: vec!["LOCAL".into()],
            host: "localhost".into(), port: String::new(), user: std::env::var("QUERYDB_PG_USER").unwrap_or_default(), database, srv: false, last_used: None }
    }

    #[tokio::test]
    async fn sqlite_roundtrip() {
        let path = std::env::temp_dir().join(format!("querydb-test-{}.sqlite", std::process::id()));
        std::fs::File::create(&path).unwrap();
        let db = Db::connect(&conn("sqlite", path.display().to_string()), "").await.unwrap();
        db.query("CREATE TABLE \"we\"\"ird\" (id INTEGER PRIMARY KEY, n REAL, s TEXT NOT NULL, b BLOB); \
                  INSERT INTO \"we\"\"ird\" VALUES (1, 2.5, 'hi', NULL), (2, NULL, 'yo', x'00ff')").await.unwrap();
        // multi-statement: the last result set wins
        let g = db.query(&format!("SELECT 1 AS x; SELECT * FROM {} ORDER BY id", db.ident("we\"ird"))).await.unwrap();
        assert_eq!(g.columns, ["id", "n", "s", "b"]);
        assert_eq!(g.rows[0], [Some("1".into()), Some("2.5".into()), Some("hi".into()), None]);
        assert_eq!(g.rows[1][1], None);
        assert!(g.rows[1][3].is_some()); // non-UTF-8 blob decodes lossily instead of failing
        assert_eq!(db.query("UPDATE \"we\"\"ird\" SET s = 'z'").await.unwrap().affected, 2);
        let (g, n) = db.query_limited("SELECT s FROM \"we\"\"ird\"", 1).await.unwrap();
        assert_eq!((g.rows.len(), n), (1, 2));
        let o = db.objects().await.unwrap();
        assert_eq!(o.rows, [[Some("we\"ird".into()), Some("table".into())]]);
        db.query("CREATE INDEX ix_s ON \"we\"\"ird\"(s)").await.unwrap();
        let ix = db.indexes("we\"ird").await.unwrap();
        assert_eq!(ix.rows, [[Some("ix_s".into()), Some("s".into()), Some("NO".into())]]);
        let [version, size, uptime, tls] = db.info().await;
        assert!(version.is_some() && size.is_some() && uptime.is_none() && tls.is_none());
        let ro = Db::connect_in(&conn("sqlite", path.display().to_string()), "", &Opts { read_only: true, ..Opts::default() }).await.unwrap();
        assert!(ro.query("SELECT count(*) FROM \"we\"\"ird\"").await.is_ok());
        assert!(ro.query("DELETE FROM \"we\"\"ird\"").await.is_err(), "read-only must refuse writes");
        ro.close().await;
        let s = db.structure("we\"ird").await.unwrap();
        assert_eq!(s.rows[0][4].as_deref(), Some("PRIMARY KEY"));
        assert_eq!(s.rows[2][2].as_deref(), Some("NO"));
        db.close().await;
        std::fs::remove_file(path).ok();
    }

    // Read-only; runs only when QUERYDB_PG_USER is set, against localhost:5432.
    #[tokio::test]
    async fn postgres_text_decode() {
        if std::env::var("QUERYDB_PG_USER").is_err() {
            return;
        }
        let db = Db::connect(&conn("postgres", String::new()), "").await.unwrap();
        let g = db.query("SELECT 42::int4 AS i, 12.50::numeric AS n, '2026-11-26 10:00+00'::timestamptz AS t, \
            '6f1c0b3e-2a7d-4c4e-9d1a-2b8f3c4d5e6f'::uuid AS u, '{\"a\":1}'::jsonb AS j, true AS b, NULL::text AS z, \
            ARRAY[1,2] AS arr, '\\x00ff'::bytea AS by").await.unwrap();
        assert_eq!(g.rows[0][0].as_deref(), Some("42"));
        assert_eq!(g.rows[0][1].as_deref(), Some("12.50"));
        assert_eq!(g.rows[0][3].as_deref(), Some("6f1c0b3e-2a7d-4c4e-9d1a-2b8f3c4d5e6f"));
        assert_eq!(g.rows[0][5].as_deref(), Some("t"));
        assert_eq!(g.rows[0][6], None);
        db.objects().await.unwrap();
        db.structure("x").await.unwrap();
        db.close().await;
    }
}
