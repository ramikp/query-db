//! Firebird over its wire protocol (rsfbclient, pure Rust), so no fbclient library is needed. The driver is
//! synchronous, so each run goes to a blocking thread behind a mutex, like duckdb.rs.
use super::{duckdb::split, err, port, Grid};
use crate::Conn;
use rsfbclient::{prelude::*, Column, ColumnToVal, Execute, Queryable, RustFbClient, Row, SqlType};
use std::sync::{Arc, Mutex};

type Connection = rsfbclient::Connection<RustFbClient>;

#[derive(Clone)]
pub struct Firebird {
    conn: Arc<Mutex<Connection>>,
    read_only: bool,
}

/// `database` is the database's path on the server (or its alias). Firebird has no TLS of its own in this driver.
pub async fn connect(c: &Conn, pw: &str, database: &str, read_only: bool) -> Result<Firebird, String> {
    let mut b = rsfbclient::builder_pure_rust();
    b.host(match c.host.trim() {
        "" => "localhost",
        h => h,
    })
    .port(port(&c.port, 3050))
    .user(if c.user.is_empty() { "SYSDBA" } else { &c.user })
    .pass(pw)
    .db_name(database.trim());
    tauri::async_runtime::spawn_blocking(move || {
        let conn = b.connect().map_err(err)?;
        Ok(Firebird { conn: Arc::new(Mutex::new(conn)), read_only })
    })
    .await
    .map_err(err)?
}

/// Rows come back as text; binary columns show as hex like the other drivers.
fn show(c: &Column) -> Option<String> {
    match &c.value {
        SqlType::Null => None,
        SqlType::Binary(b) | SqlType::Octets(b) => Some(b.iter().map(|x| format!("{x:02x}")).collect()),
        SqlType::Array(_) => Some("(array)".into()),
        _ => ColumnToVal::<String>::to_val(c.clone()).ok(),
    }
}

/// True for statements that open a cursor; everything else goes through execute.
fn returns_rows(sql: &str) -> bool {
    matches!(sql.split_whitespace().next().map(str::to_uppercase).as_deref(), Some("SELECT" | "WITH" | "VALUES"))
}

fn one(conn: &mut impl Queryable, sql: &str, limit: usize) -> Result<Grid, String> {
    let (mut columns, mut rows, mut n) = (Vec::new(), Vec::new(), 0usize);
    for row in conn.query_iter::<(), Row>(sql, ()).map_err(err)? {
        let row = row.map_err(err)?;
        if n == 0 {
            columns = row.cols.iter().map(|c| c.name.to_string()).collect();
        }
        n += 1;
        if rows.len() < limit {
            rows.push(row.cols.iter().map(show).collect());
        }
    }
    // the row count rides in `affected` here, and run() moves it to the total
    Ok(Grid { columns, rows, affected: n as u64 })
}

impl Firebird {
    /// Runs one or more statements (split on `;`, except EXECUTE BLOCK and stored code); the last one that returned
    /// rows is shown, cut to `limit`. Read-only connections run in a read-only transaction, which Firebird
    /// enforces itself (DDL included), then roll back.
    pub async fn run(&self, sql: &str, limit: usize) -> Result<(Grid, usize), String> {
        let (conn, sql, read_only) = (self.conn.clone(), sql.trim().to_string(), self.read_only);
        tauri::async_runtime::spawn_blocking(move || {
            let mut conn = conn.lock().map_err(|_| "The Firebird connection is unusable after an earlier crash".to_string())?;
            let statements = if is_block(&sql) { vec![sql.clone()] } else { split(&sql) };
            let work = |db: &mut dyn FnMut(&str) -> Result<(Option<Grid>, u64), String>| -> Result<(Grid, usize), String> {
                let (mut shown, mut total, mut affected) = (Grid::default(), 0usize, 0u64);
                for s in &statements {
                    let text = if is_block(s) { s.as_str() } else { s.trim_end_matches(';') };
                    match db(text)? {
                        (Some(g), _) => (total, shown) = (g.affected as usize, Grid { affected: 0, ..g }),
                        (None, n) => affected += n,
                    }
                }
                shown.affected = affected;
                Ok((shown, total))
            };
            if read_only {
                let cfg = transaction_builder().read_only().build();
                conn.with_transaction_config(cfg, |tr| {
                    let r = work(&mut |s| step(tr, s, limit));
                    Ok(r) // always roll back below, whatever happened
                })
                .map_err(err)?
            } else {
                work(&mut |s| step(&mut *conn, s, limit))
            }
        })
        .await
        .map_err(err)?
    }
}

fn step<T: Queryable + Execute>(db: &mut T, s: &str, limit: usize) -> Result<(Option<Grid>, u64), String> {
    if returns_rows(s) {
        one(db, s, limit).map(|g| (Some(g), 0))
    } else {
        db.execute(s, ()).map(|n| (None, n as u64)).map_err(err)
    }
}

/// EXECUTE BLOCK and stored code hold `;` themselves, so they run whole instead of being split.
fn is_block(sql: &str) -> bool {
    let w: Vec<String> = sql.split_whitespace().take(5).map(str::to_uppercase).collect();
    let w: Vec<&str> = w.iter().map(String::as_str).collect();
    w.first() == Some(&"EXECUTE") && w.get(1) == Some(&"BLOCK")
        || (matches!(w.first(), Some(&"CREATE" | &"ALTER" | &"RECREATE")) && w.iter().any(|x| ["PROCEDURE", "TRIGGER", "FUNCTION", "PACKAGE"].contains(x)))
}

/// Paging needs Firebird 3 or newer.
pub(super) const PAGE: fn(u32, u32) -> String = |limit, offset| format!("OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY");

pub(super) const OBJECTS: &str = "SELECT TRIM(RDB$RELATION_NAME), CASE WHEN RDB$VIEW_BLR IS NULL THEN 'table' ELSE 'view' END FROM RDB$RELATIONS \
    WHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0 ORDER BY 1";

/// Version and the database's size (pages in use times page size, in bytes; needs MON$ access).
pub(super) const INFO: [&str; 3] = [
    "SELECT rdb$get_context('SYSTEM', 'ENGINE_VERSION') FROM RDB$DATABASE",
    "SELECT CAST(MON$PAGES * MON$PAGE_SIZE AS VARCHAR(30)) FROM MON$DATABASE",
    "SELECT CAST(DATEDIFF(SECOND FROM MON$CREATION_DATE TO CURRENT_TIMESTAMP) AS VARCHAR(30)) FROM MON$DATABASE",
];

/// `t`: the table name as a quoted literal. Firebird keeps names in upper case unless they were quoted.
pub(super) fn structure(t: &str) -> String {
    format!(
        "SELECT TRIM(rf.RDB$FIELD_NAME), \
           TRIM(CASE f.RDB$FIELD_TYPE WHEN 7 THEN 'SMALLINT' WHEN 8 THEN 'INTEGER' WHEN 10 THEN 'FLOAT' WHEN 12 THEN 'DATE' WHEN 13 THEN 'TIME' \
             WHEN 14 THEN 'CHAR(' || f.RDB$CHARACTER_LENGTH || ')' WHEN 16 THEN CASE WHEN f.RDB$FIELD_SCALE < 0 THEN 'NUMERIC(' || COALESCE(f.RDB$FIELD_PRECISION, 18) || ',' || -f.RDB$FIELD_SCALE || ')' ELSE 'BIGINT' END \
             WHEN 23 THEN 'BOOLEAN' WHEN 27 THEN 'DOUBLE PRECISION' WHEN 35 THEN 'TIMESTAMP' WHEN 37 THEN 'VARCHAR(' || f.RDB$CHARACTER_LENGTH || ')' \
             WHEN 261 THEN CASE f.RDB$FIELD_SUB_TYPE WHEN 1 THEN 'BLOB SUB_TYPE TEXT' ELSE 'BLOB' END ELSE 'TYPE ' || f.RDB$FIELD_TYPE END), \
           CASE WHEN COALESCE(rf.RDB$NULL_FLAG, 0) = 1 THEN 'NO' ELSE 'YES' END, \
           COALESCE(TRIM(rf.RDB$DEFAULT_SOURCE), ''), \
           CASE WHEN EXISTS (SELECT 1 FROM RDB$RELATION_CONSTRAINTS rc JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = rc.RDB$INDEX_NAME \
             WHERE rc.RDB$RELATION_NAME = rf.RDB$RELATION_NAME AND rc.RDB$CONSTRAINT_TYPE = 'PRIMARY KEY' AND s.RDB$FIELD_NAME = rf.RDB$FIELD_NAME) THEN 'PRIMARY KEY' ELSE '' END \
         FROM RDB$RELATION_FIELDS rf JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME = rf.RDB$FIELD_SOURCE WHERE rf.RDB$RELATION_NAME = {t} ORDER BY rf.RDB$FIELD_POSITION"
    )
}

pub(super) fn indexes(t: &str) -> String {
    format!(
        "SELECT TRIM(i.RDB$INDEX_NAME), LIST(TRIM(s.RDB$FIELD_NAME), ', '), CASE WHEN COALESCE(i.RDB$UNIQUE_FLAG, 0) = 1 THEN 'YES' ELSE 'NO' END \
         FROM RDB$INDICES i JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = i.RDB$INDEX_NAME \
         WHERE i.RDB$RELATION_NAME = {t} GROUP BY i.RDB$INDEX_NAME, i.RDB$UNIQUE_FLAG ORDER BY 1"
    )
}

/// Views only: Firebird keeps a view's source text; tables have none (isql -x extracts them).
pub(super) fn ddl(t: &str) -> String {
    format!("SELECT RDB$VIEW_SOURCE FROM RDB$RELATIONS WHERE RDB$RELATION_NAME = {t} AND RDB$VIEW_SOURCE IS NOT NULL")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_and_cursors() {
        assert!(is_block("execute block as begin end"));
        assert!(is_block("CREATE OR ALTER TRIGGER t FOR a BEFORE INSERT AS BEGIN END"));
        assert!(!is_block("CREATE TABLE t (a INT)"));
        assert!(returns_rows("  select 1 from rdb$database"));
        assert!(!returns_rows("insert into t values (1)"));
    }
}
