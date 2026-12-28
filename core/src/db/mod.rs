//! SQL pools (and the MongoDB client) behind one type: connecting and running queries. Each database has its own file; schema.rs dispatches introspection.
use crate::Conn;
use futures_util::TryStreamExt;
use serde::Serialize;
use sqlx::{Column, Either, Executor, Row};

pub(crate) mod files;
pub mod mongodb;
mod neo4j;
pub mod opensearch;
mod db2;
mod duckdb;
mod firebird;
mod hana;
mod httpsql;
mod sqlserver;
mod oracle;
pub mod redis;
mod mysql;
mod postgres;
mod schema;
mod sqlite;

// ponytail: one connection per database, so BEGIN/SET carry across runs like psql.
// The cost: a long query makes sidebar clicks wait. Add a second pool for browsing if that hurts.
#[derive(Clone)]
pub enum Db {
    Pg(sqlx::PgPool),
    My(sqlx::MySqlPool),
    Lite(sqlx::SqlitePool),
    /// Client plus the database being browsed. See mongodb.rs.
    Mongo(::mongodb::Client, String),
    /// Driver, database, read-only. See neo4j.rs.
    Neo(neo4rs::Graph, String, bool),
    /// OpenSearch over REST. See opensearch.rs.
    Search(opensearch::Search),
    /// Druid, ClickHouse, Trino and Turso over HTTP. See httpsql.rs.
    Sql(opensearch::Search, httpsql::Flavor),
    /// Redis and Valkey. See redis.rs.
    Redis(redis::Kv),
    /// Embedded DuckDB file. See duckdb.rs.
    Duck(duckdb::Duck),
    /// SQL Server and Azure SQL over TDS. See sqlserver.rs.
    Mssql(sqlserver::Mssql),
    /// Oracle over OCI. See oracle.rs.
    Oracle(oracle::Ora),
    /// IBM Db2 over ODBC. See db2.rs.
    Db2(db2::Db2),
    /// SAP HANA over its own protocol. See hana.rs.
    Hana(hana::Hana),
    /// Firebird over its wire protocol. See firebird.rs.
    Firebird(firebird::Firebird),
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
        let mut s = Executor::fetch_many($pool, sqlx::raw_sql($sql));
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

pub(crate) fn port(p: &str, default: u16) -> u16 {
    p.trim().parse().unwrap_or(default)
}

/// How the open connection differs from the saved one: another database or schema, or read-only.
#[derive(Clone, Default)]
pub struct Opts {
    pub database: Option<String>,
    pub schema: Option<String>, // Postgres: first on the search path, so the sidebar and unqualified names use it
    pub read_only: bool,        // enforced by the database where it can; MongoDB is checked in commands.rs
}

impl Db {
    pub async fn connect(c: &Conn, pw: &str) -> Result<Db, String> {
        Self::connect_in(c, pw, &Opts::default()).await
    }

    pub async fn connect_in(c: &Conn, pw: &str, opts: &Opts) -> Result<Db, String> {
        let database = opts.database.as_deref().unwrap_or(&c.database);
        Ok(match c.driver.as_str() {
            "postgres" => Db::Pg(postgres::connect(c, pw, database, opts).await?),
            "mysql" => Db::My(mysql::connect(c, pw, database, opts).await?),
            "sqlite" => Db::Lite(sqlite::connect(database, opts).await?),
            "mongodb" => {
                let (client, db) = mongodb::connect(c, pw).await?;
                Db::Mongo(client, db)
            }
            "neo4j" => {
                let (graph, db) = neo4j::connect(c, pw).await?;
                Db::Neo(graph, db, opts.read_only)
            }
            "opensearch" => Db::Search(opensearch::connect(c, pw, opts.read_only, 9200, Some("")).await?),
            "firebird" => Db::Firebird(firebird::connect(c, pw, database, opts.read_only).await?),
            "hana" => Db::Hana(hana::connect(c, pw, database, opts.read_only).await?),
            "db2" => Db::Db2(db2::connect(c, pw, database, opts.read_only).await?),
            "oracle" => Db::Oracle(oracle::connect(c, pw, database, opts.read_only).await?),
            "mssql" => Db::Mssql(sqlserver::connect(c, pw, database, opts.read_only).await?),
            "duckdb" => Db::Duck(duckdb::connect(database, opts)?),
            "redis" => Db::Redis(redis::connect(c, pw, database, opts.read_only).await?),
            "druid" | "clickhouse" | "trino" | "turso" | "d1" | "databricks" | "snowflake" => {
                let (s, f) = httpsql::connect(c, pw, database, opts.read_only).await?;
                Db::Sql(s, f)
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
            Db::Neo(..) | Db::Search(_) | Db::Sql(..) | Db::Redis(_) | Db::Duck(_) | Db::Mssql(_) | Db::Oracle(_) | Db::Db2(_) | Db::Hana(_) | Db::Firebird(_) => {} // closes when dropped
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
            Db::Neo(g, db, read_only) => neo4j::command(g, db, *read_only, sql, limit).await?,
            Db::Sql(s, f) => f.run(s, sql, limit).await?,
            Db::Duck(d) => d.run(sql, limit).await?,
            Db::Mssql(m) => m.run(sql, limit).await?,
            Db::Oracle(o) => o.run(sql, limit).await?,
            Db::Db2(d) => d.run(sql, limit).await?,
            Db::Hana(h) => h.run(sql, limit).await?,
            Db::Firebird(f) => f.run(sql, limit).await?,
            Db::Redis(k) => {
                let mut g = k.command(sql).await?;
                let n = g.rows.len();
                g.rows.truncate(limit);
                (g, n)
            }
            Db::Search(s) => {
                let mut g = s.command(sql).await?;
                let n = g.rows.len();
                g.rows.truncate(limit);
                (g, n)
            }
            Db::Mongo(c, db) => {
                // ponytail: Mongo returns the whole first batch; trim it here
                let mut g = mongodb::command(c, db, sql).await?;
                let n = g.rows.len();
                g.rows.truncate(limit);
                (g, n)
            }
        })
    }

    /// Like `query_limited`, but cancellable on Postgres and MySQL: `started` gets the server's id for the
    /// connection before the query runs, and returns a guard held while it runs (None: don't run it).
    /// SQLite and MongoDB just run.
    pub async fn query_tracked<G>(&self, sql: &str, limit: usize, started: impl FnOnce(String) -> Option<G>) -> Result<(Grid, usize), String> {
        // The id query and the user's query share one checkout, so the id can't belong to another run.
        macro_rules! tracked {
            ($pool:expr, $id_sql:expr) => {{
                let mut c = $pool.acquire().await.map_err(err)?;
                let row = Executor::fetch_one(&mut *c, sqlx::raw_sql($id_sql)).await.map_err(err)?;
                // declared after `c`, so it's dropped before the connection goes back to the pool
                let _guard = started(cell(&row, 0).ok_or("No connection id")?).ok_or("Query cancelled")?;
                run!(&mut *c, sql, limit)
            }};
        }
        Ok(match self {
            Db::Pg(p) => tracked!(p, "SELECT pg_backend_pid()"),
            Db::My(p) => tracked!(p, "SELECT CONNECTION_ID()"),
            _ => return self.query_limited(sql, limit).await,
        })
    }

    /// Stops what the connection `id` is running, from a second short-lived connection.
    pub async fn cancel(&self, id: &str) -> Result<(), String> {
        let id: u64 = id.parse().map_err(err)?;
        macro_rules! side {
            ($pool:ident, $p:expr, $sql:expr) => {{
                let side = sqlx::$pool::connect_with((*$p.connect_options()).clone()).await.map_err(err)?;
                let sent = sqlx::raw_sql(&$sql).execute(&side).await.map_err(err);
                side.close().await;
                sent?;
            }};
        }
        match self {
            Db::Pg(p) => side!(PgPool, p, format!("SELECT pg_cancel_backend({id})")),
            Db::My(p) => side!(MySqlPool, p, format!("KILL QUERY {id}")),
            _ => return Err("This database can't cancel a running query".into()),
        }
        Ok(())
    }

    /// A page of rows (or documents). The total count comes with the first page only (offset 0):
    /// later pages keep it, so scrolling doesn't re-count the table each time.
    pub async fn page(&self, table: &str, limit: u32, offset: u32) -> Result<(Grid, Option<String>), String> {
        match self {
            Db::Mongo(c, db) => return mongodb::page(c, db, table, limit, offset).await,
            Db::Neo(g, db, _) => return neo4j::page(g, db, table, limit, offset).await,
            Db::Search(s) => return s.page(table, limit, offset).await,
            Db::Redis(k) => return k.page(table, limit, offset).await,
            _ => {}
        }
        let t = self.ident(table);
        let paging = match self {
            Db::Sql(_, f) => f.page(limit, offset),
            Db::Oracle(_) => oracle::PAGE(limit, offset),
            Db::Db2(_) => db2::page(limit, offset),
            Db::Firebird(_) => firebird::PAGE(limit, offset),
            Db::Mssql(_) => format!("ORDER BY (SELECT NULL) OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY"),
            _ => format!("LIMIT {limit} OFFSET {offset}"),
        };
        let cols = self.select_list(table).await;
        let mut grid = self.query(&format!("SELECT {cols} FROM {t} {paging}")).await?;
        grid.affected = 0; // a read changes nothing; SQLite would repeat the count of the last write (after a truncate: "8 rows affected")
        let total = if offset == 0 { self.total(table, &t).await } else { None };
        Ok((grid, total))
    }

    /// Checks the connection works. MongoDB and Neo4j already pinged in connect.
    pub async fn ping(&self) -> Result<(), String> {
        match self {
            Db::Mongo(..) | Db::Neo(..) | Db::Search(_) | Db::Redis(_) => Ok(()), // pinged in connect
            Db::Db2(_) => self.query("VALUES 1").await.map(|_| ()), // Db2 has no bare SELECT 1
            Db::Hana(_) => self.query("SELECT 1 FROM DUMMY").await.map(|_| ()), // HANA wants a FROM
            _ => self.query("SELECT 1").await.map(|_| ()),
        }
    }

    pub fn ident(&self, name: &str) -> String {
        match self {
            Db::Mssql(_) => format!("[{}]", name.replace(']', "]]")),
            Db::My(_) | Db::Sql(_, httpsql::Flavor::Databricks(..)) => format!("`{}`", name.replace('`', "``")),
            _ => format!("\"{}\"", name.replace('"', "\"\"")),
        }
    }

    /// `*`, except on Postgres with the setting on: PostGIS geometry / geography columns come back as WKT text.
    async fn select_list(&self, table: &str) -> String {
        let star = "*".to_string();
        if !matches!(self, Db::Pg(_)) || !crate::session::GEOM_WKT.load(std::sync::atomic::Ordering::Relaxed) {
            return star;
        }
        let name = table.replace('\'', "''");
        let Ok(g) = self.query(&format!("SELECT column_name, udt_name FROM information_schema.columns WHERE table_name = '{name}' AND table_schema = ANY(current_schemas(false)) ORDER BY ordinal_position")).await else { return star };
        if !g.rows.iter().any(|r| matches!(r[1].as_deref(), Some("geometry" | "geography"))) {
            return star;
        }
        g.rows.iter().map(|r| {
            let c = self.ident(r[0].as_deref().unwrap_or_default());
            if matches!(r[1].as_deref(), Some("geometry" | "geography")) { format!("ST_AsText({c}) AS {c}") } else { c }
        }).collect::<Vec<_>>().join(", ")
    }

    /// The table's row count: exact, or, past the Settings threshold on Postgres / MySQL, the planner's estimate.
    async fn total(&self, table: &str, t: &str) -> Option<String> {
        let over = crate::session::ESTIMATE_OVER.load(std::sync::atomic::Ordering::Relaxed);
        if over > 0 {
            let name = table.replace('\'', "''");
            let est = match self {
                Db::Pg(_) => self.scalar(&format!("SELECT reltuples::bigint FROM pg_class WHERE oid = to_regclass('{}')", t.replace('\'', "''"))).await,
                Db::My(_) => self.scalar(&format!("SELECT TABLE_ROWS FROM information_schema.TABLES WHERE table_schema = DATABASE() AND table_name = '{name}'")).await,
                _ => None,
            };
            // -1 / NULL: never analysed, so there is no estimate to trust
            if let Some(n) = est.and_then(|s| s.parse::<i64>().ok()).filter(|n| *n >= 0 && *n as u64 > over) {
                return Some(n.to_string());
            }
        }
        self.scalar(&format!("SELECT COUNT(*) FROM {t}")).await
    }

    async fn scalar(&self, sql: &str) -> Option<String> {
        self.query(sql).await.ok()?.rows.into_iter().next()?.into_iter().next()?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn(driver: &str, database: String) -> Conn {
        Conn { id: "t".into(), name: "t".into(), driver: driver.into(), kind: String::new(), tags: vec!["LOCAL".into()],
            host: "localhost".into(), port: String::new(), user: std::env::var("QUERYDB_PG_USER").unwrap_or_default(), database, srv: false, tls: String::new(), ca_cert: String::new(), last_used: None, folder: String::new() }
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
        let (tx, mut rx) = (std::sync::Mutex::new(None), None::<String>);
        let run = db.query_tracked("SELECT pg_sleep(30)", 1, |id| { *tx.lock().unwrap() = Some(id); Some(()) });
        let stop = async {
            while rx.is_none() {
                tokio::task::yield_now().await;
                rx = tx.lock().unwrap().clone();
            }
            // retried: the first cancel can arrive before the sleep has started
            loop {
                db.cancel(rx.as_deref().unwrap()).await.unwrap();
                tokio::task::yield_now().await;
            }
        };
        tokio::select! {
            r = run => assert!(r.err().unwrap().contains("cancel")),
            _ = stop => unreachable!(),
        }
        db.objects().await.unwrap();
        db.structure("x").await.unwrap();
        db.close().await;
    }
}
