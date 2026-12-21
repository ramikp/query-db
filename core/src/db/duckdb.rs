//! DuckDB: an embedded database in a local file (or in memory when no file is given).
//! The driver is synchronous, so each run goes to a blocking thread behind a mutex.
use super::{err, files, Grid, Opts};
use duckdb::{types::{TimeUnit, Value}, AccessMode, Config, Connection};
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct Duck(Arc<Mutex<Connection>>);

/// `database` is the file path; empty opens an in-memory database. A missing file is created, unless read-only.
pub fn connect(database: &str, opts: &Opts) -> Result<Duck, String> {
    let path = files::expand(database);
    let mode = if opts.read_only { AccessMode::ReadOnly } else { AccessMode::Automatic };
    let conn = if path.trim().is_empty() {
        Connection::open_in_memory()
    } else {
        Connection::open_with_flags(path, Config::default().access_mode(mode).map_err(err)?)
    };
    Ok(Duck(Arc::new(Mutex::new(conn.map_err(err)?))))
}

impl Duck {
    /// Runs one or more statements. Like the SQL pools, the last one that returned rows is shown, cut to `limit`;
    /// the count of rows INSERT / UPDATE / DELETE touched goes to `affected`.
    pub async fn run(&self, sql: &str, limit: usize) -> Result<(Grid, usize), String> {
        let (conn, sql) = (self.0.clone(), sql.to_string());
        tauri::async_runtime::spawn_blocking(move || {
            let conn = conn.lock().map_err(|_| "The DuckDB connection is unusable after an earlier crash".to_string())?;
            let (mut shown, mut total, mut affected) = (Grid::default(), 0usize, 0u64);
            for s in split(&sql) {
                let dml = ["INSERT", "UPDATE", "DELETE"].contains(&s.split_whitespace().next().unwrap_or("").to_uppercase().as_str());
                let mut stmt = conn.prepare(&s).map_err(err)?;
                let mut rows = stmt.query([]).map_err(err)?;
                let (mut g, mut n) = (Grid::default(), 0usize);
                while let Some(row) = rows.next().map_err(err)? {
                    if g.columns.is_empty() {
                        g.columns = row.as_ref().column_names();
                    }
                    n += 1;
                    if g.rows.len() < limit {
                        g.rows.push((0..g.columns.len()).map(|i| row.get::<_, Value>(i).ok().and_then(|v| show(&v))).collect());
                    }
                }
                if g.columns.is_empty() {
                    g.columns = rows.as_ref().map(|s| s.column_names()).unwrap_or_default();
                }
                if dml {
                    affected += g.rows.first().and_then(|r| r.first().cloned().flatten()).and_then(|c| c.parse::<u64>().ok()).unwrap_or(0);
                } else if !g.columns.is_empty() || shown.columns.is_empty() {
                    (shown, total) = (g, n);
                }
            }
            shown.affected = affected;
            Ok((shown, total))
        })
        .await
        .map_err(err)?
    }
}

/// Splits on `;` outside quotes and comments; blank pieces are dropped.
pub(super) fn split(sql: &str) -> Vec<String> {
    let (mut out, mut cur) = (Vec::new(), String::new());
    let mut chars = sql.chars().peekable();
    while let Some(c) = chars.next() {
        cur.push(c);
        match c {
            '\'' | '"' => {
                while let Some(d) = chars.next() {
                    cur.push(d);
                    if d == c {
                        break;
                    }
                }
            }
            '-' if chars.peek() == Some(&'-') => {
                while let Some(&d) = chars.peek() {
                    if d == '\n' {
                        break;
                    }
                    cur.push(chars.next().unwrap());
                }
            }
            '/' if chars.peek() == Some(&'*') => {
                let mut prev = ' ';
                for d in chars.by_ref() {
                    cur.push(d);
                    if prev == '*' && d == '/' {
                        break;
                    }
                    prev = d;
                }
            }
            ';' => {
                cur.pop();
                out.push(std::mem::take(&mut cur));
            }
            _ => {}
        }
    }
    out.push(cur);
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

fn micros(unit: &TimeUnit, n: i64) -> i64 {
    match unit {
        TimeUnit::Second => n * 1_000_000,
        TimeUnit::Millisecond => n * 1_000,
        TimeUnit::Microsecond => n,
        TimeUnit::Nanosecond => n / 1_000,
    }
}

/// One cell as text: temporal values read as dates, nested values as [a, b] / {k: v}.
fn show(v: &Value) -> Option<String> {
    let list = |items: &[Value]| format!("[{}]", items.iter().map(|x| show(x).unwrap_or_else(|| "NULL".into())).collect::<Vec<_>>().join(", "));
    Some(match v {
        Value::Null => return None,
        Value::Boolean(b) => b.to_string(),
        Value::TinyInt(n) => n.to_string(),
        Value::SmallInt(n) => n.to_string(),
        Value::Int(n) => n.to_string(),
        Value::BigInt(n) => n.to_string(),
        Value::HugeInt(n) => n.to_string(),
        Value::UTinyInt(n) => n.to_string(),
        Value::USmallInt(n) => n.to_string(),
        Value::UInt(n) => n.to_string(),
        Value::UBigInt(n) => n.to_string(),
        Value::UHugeInt(n) => n.to_string(),
        Value::Float(n) => n.to_string(),
        Value::Double(n) => n.to_string(),
        Value::Decimal(d) => d.to_string(),
        Value::Text(s) | Value::Enum(s) => s.clone(),
        Value::Blob(b) | Value::Geometry(b) => String::from_utf8_lossy(b).into_owned(),
        Value::Date32(d) => chrono::NaiveDate::from_num_days_from_ce_opt(d + 719_163).map_or_else(|| d.to_string(), |x| x.to_string()),
        Value::Timestamp(u, n) => chrono::DateTime::from_timestamp_micros(micros(u, *n)).map_or_else(|| n.to_string(), |t| t.naive_utc().to_string()),
        Value::Time64(u, n) => {
            let us = micros(u, *n);
            let (s, f) = (us / 1_000_000, us % 1_000_000);
            let base = format!("{:02}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60);
            if f == 0 { base } else { format!("{base}.{f:06}") }
        }
        Value::Interval { months, days, nanos } => format!("{months} mon {days} d {} s", *nanos as f64 / 1e9),
        Value::List(items) | Value::Array(items) => list(items),
        Value::Struct(m) => format!("{{{}}}", m.iter().map(|(k, v)| format!("{k}: {}", show(v).unwrap_or_else(|| "NULL".into()))).collect::<Vec<_>>().join(", ")),
        Value::Map(m) => format!("{{{}}}", m.iter().map(|(k, v)| format!("{}={}", show(k).unwrap_or_default(), show(v).unwrap_or_else(|| "NULL".into()))).collect::<Vec<_>>().join(", ")),
        Value::Union(inner) => return show(inner),
        other => format!("{other:?}"), // Value is non_exhaustive
    })
}

pub(super) const OBJECTS: &str = "SELECT table_name, CASE WHEN table_type = 'VIEW' THEN 'view' ELSE 'table' END FROM information_schema.tables \
    WHERE table_schema = current_schema() ORDER BY 1";

/// Version and size on disk.
pub(super) const INFO: [&str; 2] = ["SELECT version()", "SELECT CAST(block_size * total_blocks AS VARCHAR) FROM pragma_database_size()"];

/// `t`: the table name as a quoted literal.
pub(super) fn structure(t: &str) -> String {
    format!(
        "SELECT c.column_name, c.data_type, c.is_nullable, c.column_default, \
         CASE WHEN EXISTS (SELECT 1 FROM duckdb_constraints() k WHERE k.table_name = c.table_name AND k.constraint_type = 'PRIMARY KEY' \
         AND list_contains(k.constraint_column_names, c.column_name)) THEN 'PRIMARY KEY' ELSE '' END \
         FROM information_schema.columns c WHERE c.table_schema = current_schema() AND c.table_name = {t} ORDER BY c.ordinal_position"
    )
}

pub(super) fn indexes(t: &str) -> String {
    format!("SELECT index_name, CAST(COALESCE(expressions, sql) AS VARCHAR), CASE WHEN is_unique THEN 'YES' ELSE 'NO' END FROM duckdb_indexes() WHERE table_name = {t} ORDER BY 1")
}

/// The table's or view's CREATE statement, then its indexes'.
pub(super) fn ddl(t: &str) -> String {
    format!(
        "SELECT sql FROM duckdb_tables() WHERE table_name = {t} UNION ALL SELECT sql FROM duckdb_views() WHERE view_name = {t} AND NOT internal \
         UNION ALL SELECT sql FROM duckdb_indexes() WHERE table_name = {t}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statements_split_outside_quotes_and_comments() {
        assert_eq!(split("SELECT ';'; -- a; b\nSELECT \"x;y\" /* ; */ ;;"), ["SELECT ';'", "-- a; b\nSELECT \"x;y\" /* ; */"]);
    }

    #[tokio::test]
    async fn roundtrip() {
        let db = connect("", &Opts::default()).unwrap();
        db.run("CREATE TABLE t (id INTEGER PRIMARY KEY, d DATE, ts TIMESTAMP, n DECIMAL(5,2), l INTEGER[], s TEXT); \
                INSERT INTO t VALUES (1, DATE '2024-03-05', TIMESTAMP '2024-03-05 10:11:12', 12.50, [1, 2], 'hi'), (2, NULL, NULL, NULL, NULL, NULL)", usize::MAX).await.unwrap();
        let (g, n) = db.run("SELECT 1; SELECT * FROM t ORDER BY id", usize::MAX).await.unwrap();
        assert_eq!((g.columns.len(), n), (6, 2));
        assert_eq!(g.rows[0], [Some("1".into()), Some("2024-03-05".into()), Some("2024-03-05 10:11:12".into()), Some("12.50".into()), Some("[1, 2]".into()), Some("hi".into())]);
        assert_eq!(g.rows[1][1], None);
        let (g, n) = db.run("SELECT id FROM t", 1).await.unwrap();
        assert_eq!((g.rows.len(), n), (1, 2));
        assert_eq!(db.run("UPDATE t SET s = 'z'", usize::MAX).await.unwrap().0.affected, 2);
        assert!(db.run("SELECT * FROM nope", usize::MAX).await.is_err());
        assert_eq!(db.run(OBJECTS, usize::MAX).await.unwrap().0.rows, [[Some("t".into()), Some("table".into())]]);
        let s = db.run(&structure("'t'"), usize::MAX).await.unwrap().0;
        assert_eq!(s.rows[0][4].as_deref(), Some("PRIMARY KEY"));
    }
}
