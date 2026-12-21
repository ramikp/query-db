//! SQL databases that answer over HTTP: Apache Druid, ClickHouse, Trino, Turso, Cloudflare D1, Databricks and Snowflake. They share opensearch.rs's
//! client; each differs in how a statement is sent and how rows come back. They browse and query: no grid edits.
use super::opensearch::{cell, enc, grid, Search};
use super::{sqlite, Grid};
use crate::Conn;
use reqwest::Method;
use serde_json::{json, Value};
use std::time::Duration;

/// What the connection talks to. ClickHouse carries its database, Trino its "catalog.schema" and user.
#[derive(Clone)]
pub enum Flavor {
    Druid,
    ClickHouse(String),
    Trino(String, String),
    Turso,
    /// The request path: account and database ids.
    D1(String),
    /// SQL warehouse id and "catalog.schema".
    Databricks(String, String),
    /// "database.schema"
    Snowflake(String),
}

pub async fn connect(c: &Conn, pw: &str, database: &str, read_only: bool) -> Result<(Search, Flavor), String> {
    // ponytail: the hosted services have no cheap ping; the first query reports bad credentials
    let (port, ping, flavor) = match c.driver.as_str() {
        "druid" => (8888, Some("status"), Flavor::Druid),
        "clickhouse" => (8123, Some("ping"), Flavor::ClickHouse(database.into())),
        "trino" => (8080, Some("v1/info"), Flavor::Trino(database.into(), if c.user.is_empty() { "querydb".into() } else { c.user.clone() })),
        // Cloudflare: host is the account id, database the D1 database's id
        "d1" => (443, None, Flavor::D1(format!("client/v4/accounts/{}/d1/database/{database}/query", c.host.trim()))),
        // Databricks: the user field holds the SQL warehouse id
        "databricks" => (443, None, Flavor::Databricks(c.user.clone(), database.into())),
        "snowflake" => (443, None, Flavor::Snowflake(database.into())),
        _ => (443, Some("health"), Flavor::Turso),
    };
    Ok((super::opensearch::connect(c, pw, read_only, port, ping).await?, flavor))
}

/// Statements that change something, by their first word. For servers that can't enforce read-only themselves.
fn is_write(text: &str) -> bool {
    const WRITES: [&str; 12] = ["INSERT", "UPDATE", "DELETE", "MERGE", "REPLACE", "CREATE", "DROP", "ALTER", "TRUNCATE", "GRANT", "REVOKE", "COMMENT"];
    WRITES.contains(&text.split_whitespace().next().unwrap_or("").to_uppercase().as_str())
}

impl Flavor {
    /// Runs one statement; keeps at most `limit` rows and returns how many there were.
    pub async fn run(&self, s: &Search, text: &str, limit: usize) -> Result<(Grid, usize), String> {
        let text = text.trim().trim_end_matches(';');
        // ClickHouse is told to be read-only below; the others are checked here
        if s.read_only() && !matches!(self, Flavor::ClickHouse(_)) && is_write(text) {
            return Err("This connection is read-only. Unlock it in the header to change data.".into());
        }
        let g = match self {
            Flavor::Druid => {
                let body = json!({ "query": text, "resultFormat": "arrayWithHeader" }).to_string();
                header_row(&s.send(Method::POST, "druid/v2/sql", &body).await?)
            }
            Flavor::ClickHouse(db) => {
                let path = format!("?default_format=JSONCompact&database={}{}", enc(db), if s.read_only() { "&readonly=1" } else { "" });
                compact(&s.send(Method::POST, &path, text).await?)
            }
            Flavor::Trino(db, user) => trino(s, db, user, text).await?,
            Flavor::D1(path) => {
                let v = s.send(Method::POST, path, &json!({ "sql": text }).to_string()).await?;
                if v["success"] == false {
                    return Err(v["errors"][0]["message"].as_str().unwrap_or("Cloudflare refused the statement").into());
                }
                let mut g = grid(&v["result"][0]["results"]);
                g.affected = v["result"][0]["meta"]["changes"].as_u64().unwrap_or(0);
                g
            }
            Flavor::Databricks(warehouse, db) => databricks(s, warehouse, db, text).await?,
            Flavor::Snowflake(db) => snowflake(s, db, text).await?,
            Flavor::Turso => {
                let body = json!({ "requests": [{ "type": "execute", "stmt": { "sql": text } }, { "type": "close" }] }).to_string();
                turso(&s.send(Method::POST, "v2/pipeline", &body).await?)?
            }
        };
        let n = g.rows.len();
        let mut g = g;
        g.rows.truncate(limit);
        Ok((g, n))
    }

    pub fn objects(&self) -> &'static str {
        match self {
            Flavor::Druid => "SELECT TABLE_NAME, CASE WHEN TABLE_TYPE = 'VIEW' THEN 'view' ELSE 'table' END FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = 'druid' ORDER BY 1",
            Flavor::ClickHouse(_) => "SELECT name, if(engine LIKE '%View', 'view', 'table') FROM system.tables WHERE database = currentDatabase() ORDER BY name",
            Flavor::Trino(..) => "SELECT table_name, CASE WHEN table_type = 'VIEW' THEN 'view' ELSE 'table' END FROM information_schema.tables WHERE table_schema = current_schema ORDER BY 1",
            Flavor::Turso | Flavor::D1(_) => sqlite::OBJECTS,
            Flavor::Databricks(..) => "SELECT table_name, CASE WHEN table_type = 'VIEW' THEN 'view' ELSE 'table' END FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY 1",
            Flavor::Snowflake(_) => "SELECT table_name, CASE WHEN table_type = 'VIEW' THEN 'view' ELSE 'table' END FROM information_schema.tables WHERE table_schema = CURRENT_SCHEMA() ORDER BY 1",
        }
    }

    /// `t`: the table name as a quoted literal.
    pub fn structure(&self, t: &str) -> String {
        let info = |schema: &str| format!("SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT, '' FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = {schema} AND TABLE_NAME = {t} ORDER BY ORDINAL_POSITION");
        match self {
            Flavor::Druid => info("'druid'"),
            Flavor::Trino(..) => info("current_schema"),
            Flavor::Databricks(..) => info("current_schema()"),
            Flavor::Snowflake(_) => info("CURRENT_SCHEMA()"),
            Flavor::ClickHouse(_) => format!("SELECT name, type, if(type LIKE 'Nullable%', 'YES', 'NO'), default_expression, if(is_in_primary_key, 'PRIMARY KEY', '') FROM system.columns WHERE database = currentDatabase() AND table = {t} ORDER BY position"),
            Flavor::Turso | Flavor::D1(_) => sqlite::structure(t),
        }
    }

    pub fn indexes(&self, t: &str) -> Option<String> {
        match self {
            Flavor::ClickHouse(_) => Some(format!("SELECT name, expr, 'NO' FROM system.data_skipping_indices WHERE database = currentDatabase() AND table = {t}")),
            Flavor::Turso | Flavor::D1(_) => Some(sqlite::indexes(t)),
            _ => None,
        }
    }

    /// `t`: the name as a quoted literal, `ident`: as a quoted identifier.
    pub fn ddl(&self, t: &str, ident: &str) -> Option<String> {
        match self {
            Flavor::ClickHouse(_) | Flavor::Trino(..) | Flavor::Databricks(..) => Some(format!("SHOW CREATE TABLE {ident}")),
            Flavor::Turso | Flavor::D1(_) => Some(sqlite::ddl(t)),
            Flavor::Snowflake(_) => Some(format!("SELECT GET_DDL('TABLE', {t})")),
            Flavor::Druid => None,
        }
    }

    /// Queries for the database in use and all databases; ClickHouse only.
    pub fn databases(&self) -> Option<(&'static str, &'static str)> {
        matches!(self, Flavor::ClickHouse(_)).then_some(("SELECT currentDatabase()", "SELECT name FROM system.databases ORDER BY name"))
    }

    /// OFFSET comes first in Trino.
    pub fn page(&self, limit: u32, offset: u32) -> String {
        if matches!(self, Flavor::Trino(..)) { format!("OFFSET {offset} LIMIT {limit}") } else { format!("LIMIT {limit} OFFSET {offset}") }
    }

    /// Version, size in bytes, uptime in seconds; None where the server won't say.
    pub async fn info(&self, s: &Search) -> [Option<String>; 3] {
        let one = |sql: &'static str| async move { self.run(s, sql, 1).await.ok()?.0.rows.into_iter().next()?.into_iter().next()? };
        match self {
            Flavor::Druid => [s.send(Method::GET, "status", "").await.ok().and_then(|v| v["version"].as_str().map(String::from)), None, None],
            Flavor::Trino(..) => [s.send(Method::GET, "v1/info", "").await.ok().and_then(|v| v["nodeVersion"]["version"].as_str().map(String::from)), None, None],
            Flavor::ClickHouse(_) => [one("SELECT version()").await, one("SELECT toString(sum(bytes_on_disk)) FROM system.parts").await, one("SELECT toString(uptime())").await],
            Flavor::Turso => [one(sqlite::INFO[0]).await, one(sqlite::INFO[1]).await, None],
            Flavor::D1(_) => [one(sqlite::INFO[0]).await, None, None],
            Flavor::Snowflake(_) => [one("SELECT CURRENT_VERSION()").await, None, None],
            Flavor::Databricks(..) => [None, None, None],
        }
    }
}

/// Druid `arrayWithHeader`: the first row is the column names.
fn header_row(v: &Value) -> Grid {
    let mut all = v.as_array().into_iter().flatten().map(|r| r.as_array().into_iter().flatten());
    let columns = all.next().map(|h| h.map(|c| c.as_str().unwrap_or("").to_string()).collect()).unwrap_or_default();
    Grid { columns, rows: all.map(|r| r.map(cell).collect()).collect(), affected: 0 }
}

/// ClickHouse `JSONCompact` (and Trino pages): column names in `meta` / `columns`, rows in `data`.
fn compact(v: &Value) -> Grid {
    let columns = v["meta"].as_array().into_iter().flatten().map(|c| c["name"].as_str().unwrap_or("").to_string()).collect();
    Grid { columns, rows: rows(&v["data"]), affected: 0 }
}

fn rows(data: &Value) -> Vec<Vec<Option<String>>> {
    data.as_array().into_iter().flatten().map(|r| r.as_array().into_iter().flatten().map(cell).collect()).collect()
}

/// Posts the statement, then follows `nextUri` until the query is done, collecting every page of rows.
async fn trino(s: &Search, db: &str, user: &str, text: &str) -> Result<Grid, String> {
    let (catalog, schema) = db.split_once('.').unwrap_or((db, ""));
    let headers: Vec<(&str, &str)> = [("X-Trino-User", user), ("X-Trino-Catalog", catalog), ("X-Trino-Schema", schema)].into_iter().filter(|(_, v)| !v.is_empty()).collect();
    let mut g = Grid::default();
    let mut v = s.send_with(Method::POST, "v1/statement", text, &headers).await?;
    loop {
        if let Some(m) = v["error"]["message"].as_str() {
            return Err(m.into());
        }
        if g.columns.is_empty() {
            g.columns = v["columns"].as_array().into_iter().flatten().map(|c| c["name"].as_str().unwrap_or("").to_string()).collect();
        }
        let page = rows(&v["data"]);
        let idle = page.is_empty();
        g.rows.extend(page);
        // nextUri is absolute; only its path is used, so a proxy in front of Trino still works
        let Some(next) = v["nextUri"].as_str().and_then(|u| reqwest::Url::parse(u).ok()) else { return Ok(g) };
        if idle {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let path = format!("{}?{}", next.path(), next.query().unwrap_or(""));
        v = s.send_with(Method::GET, &path, "", &headers).await?;
    }
}

/// Databricks' statement API: waits up to 50 s for the result, which comes back inline.
async fn databricks(s: &Search, warehouse: &str, db: &str, text: &str) -> Result<Grid, String> {
    let (catalog, schema) = db.split_once('.').unwrap_or((db, ""));
    let mut body = json!({ "warehouse_id": warehouse, "statement": text, "wait_timeout": "50s", "on_wait_timeout": "CANCEL", "format": "JSON_ARRAY", "disposition": "INLINE" });
    for (k, v) in [("catalog", catalog), ("schema", schema)] {
        if !v.is_empty() {
            body[k] = v.into();
        }
    }
    let v = s.send(Method::POST, "api/2.0/sql/statements", &body.to_string()).await?;
    if v["status"]["state"] != "SUCCEEDED" {
        return Err(v["status"]["error"]["message"].as_str().map(String::from).unwrap_or_else(|| format!("Statement {}", v["status"]["state"].as_str().unwrap_or("failed").to_lowercase())));
    }
    let columns = v["manifest"]["schema"]["columns"].as_array().into_iter().flatten().map(|c| c["name"].as_str().unwrap_or("").to_string()).collect();
    Ok(Grid { columns, rows: rows(&v["result"]["data_array"]), affected: 0 })
}

/// Snowflake's SQL API with a programmatic access token: polls while it answers 202, then reads every partition.
async fn snowflake(s: &Search, db: &str, text: &str) -> Result<Grid, String> {
    let (database, schema) = db.split_once('.').unwrap_or((db, ""));
    let headers = [("X-Snowflake-Authorization-Token-Type", "PROGRAMMATIC_ACCESS_TOKEN"), ("Accept", "application/json")];
    let mut body = json!({ "statement": text, "timeout": 60 });
    for (k, v) in [("database", database), ("schema", schema)] {
        if !v.is_empty() {
            body[k] = v.into();
        }
    }
    let mut v = s.send_with(Method::POST, "api/v2/statements", &body.to_string(), &headers).await?;
    for _ in 0..120 {
        let Some(url) = v["statementStatusUrl"].as_str().filter(|_| v["resultSetMetaData"].is_null()) else { break };
        tokio::time::sleep(Duration::from_millis(500)).await;
        v = s.send_with(Method::GET, url, "", &headers).await?;
    }
    let columns = v["resultSetMetaData"]["rowType"].as_array().into_iter().flatten().map(|c| c["name"].as_str().unwrap_or("").to_string()).collect();
    let mut g = Grid { columns, rows: rows(&v["data"]), affected: 0 };
    let (handle, parts) = (v["statementHandle"].as_str().unwrap_or(""), v["resultSetMetaData"]["partitionInfo"].as_array().map_or(0, Vec::len));
    for i in 1..parts {
        let more = s.send_with(Method::GET, &format!("api/v2/statements/{handle}?partition={i}"), "", &headers).await?;
        g.rows.extend(rows(&more["data"]));
    }
    Ok(g)
}

/// Turso's pipeline reply: `results[0].response.result` with typed values like {"type":"integer","value":"1"}.
fn turso(v: &Value) -> Result<Grid, String> {
    let r = &v["results"][0];
    if r["type"] == "error" {
        return Err(r["error"]["message"].as_str().unwrap_or("Turso refused the statement").into());
    }
    let res = &r["response"]["result"];
    let columns = res["cols"].as_array().into_iter().flatten().map(|c| c["name"].as_str().unwrap_or("").to_string()).collect();
    let rows = res["rows"].as_array().into_iter().flatten().map(|row| row.as_array().into_iter().flatten().map(|c| if c["type"] == "null" { None } else { cell(&c["value"]) }).collect()).collect();
    Ok(Grid { columns, rows, affected: res["affected_row_count"].as_u64().unwrap_or(0) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replies_become_grids() {
        let g = header_row(&json!([["a", "b"], [1, null], ["x", true]]));
        assert_eq!((g.columns, g.rows.len(), g.rows[0][1].clone()), (vec!["a".into(), "b".into()], 2, None));
        let g = compact(&json!({ "meta": [{ "name": "n", "type": "UInt64" }], "data": [["5"]], "rows": 1 }));
        assert_eq!((g.columns, g.rows), (vec!["n".to_string()], vec![vec![Some("5".to_string())]]));
        let t = json!({ "results": [{ "type": "ok", "response": { "result": { "cols": [{ "name": "id" }, { "name": "s" }],
            "rows": [[{ "type": "integer", "value": "7" }, { "type": "null" }]], "affected_row_count": 0 } } }, { "type": "ok" }] });
        let g = turso(&t).unwrap();
        assert_eq!((g.columns, g.rows), (vec!["id".to_string(), "s".to_string()], vec![vec![Some("7".to_string()), None]]));
        assert!(turso(&json!({ "results": [{ "type": "error", "error": { "message": "no such table" } }] })).err().unwrap().contains("no such table"));
    }

    #[test]
    fn writes_are_spotted() {
        assert!(is_write("  insert into t values (1)"));
        assert!(is_write("DROP TABLE t"));
        assert!(!is_write("SELECT 1"));
        assert!(!is_write("WITH x AS (SELECT 1) SELECT * FROM x"));
        assert_eq!(Flavor::Trino(String::new(), String::new()).page(10, 20), "OFFSET 20 LIMIT 10");
    }
}
