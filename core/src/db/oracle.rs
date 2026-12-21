//! Oracle Database over OCI (the `oracle` crate). It loads Oracle's Instant Client libraries when it connects,
//! so they must be installed on the machine; the app says so if they aren't. The driver is synchronous, so each
//! run goes to a blocking thread behind a mutex, like duckdb.rs.
use super::{duckdb::split, err, port, Grid};
use crate::Conn;
use oracle::Connection;
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct Ora {
    conn: Arc<Mutex<Connection>>,
    read_only: bool,
}

const MISSING_CLIENT: &str = "Oracle Instant Client isn't installed. Download the Basic or Basic Light package from \
    oracle.com/database/technologies/instant-client, unzip it, and either put it in your library path or (macOS) link it into ~/lib.";

fn explain(e: oracle::Error) -> String {
    let m = e.to_string();
    if m.contains("DPI-1047") { format!("{MISSING_CLIENT}\n\n{m}") } else { m }
}

/// `database` is the service name (e.g. XEPDB1 or FREEPDB1); `srv` means TCPS (an encrypted listener).
/// Dates and timestamps are set to ISO format for the session, so they read the same everywhere.
pub async fn connect(c: &Conn, pw: &str, database: &str, read_only: bool) -> Result<Ora, String> {
    let host = match c.host.trim() {
        "" => "localhost",
        h => h,
    };
    let service = database.trim();
    let target = format!("{}://{host}:{}/{service}", if c.srv { "tcps" } else { "tcp" }, port(&c.port, 1521));
    let user = if c.user.is_empty() { "system".to_string() } else { c.user.clone() };
    let pw = pw.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = Connection::connect(user, pw, target).map_err(explain)?;
        conn.execute("ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS' NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF'", &[]).map_err(explain)?;
        conn.set_autocommit(!read_only); // writable: each statement commits, as in the other drivers
        Ok(Ora { conn: Arc::new(Mutex::new(conn)), read_only })
    })
    .await
    .map_err(err)?
}

/// A PL/SQL block or stored-code definition holds `;` itself, so it runs whole instead of being split.
fn is_block(sql: &str) -> bool {
    let w: Vec<String> = sql.split_whitespace().take(5).map(str::to_uppercase).collect();
    let w: Vec<&str> = w.iter().map(String::as_str).collect();
    matches!(w.first(), Some(&"BEGIN" | &"DECLARE"))
        || (w.first() == Some(&"CREATE") && w.iter().any(|x| ["FUNCTION", "PROCEDURE", "TRIGGER", "PACKAGE", "TYPE"].contains(x)))
}

impl Ora {
    /// Runs one or more statements (split on `;` unless it is PL/SQL); the last one that returned rows is shown,
    /// cut to `limit`. Rows changed by DML go to `affected`. Read-only connections refuse writes, and also run
    /// in a read-only transaction that is rolled back, since DDL and PL/SQL can't be told from reads by their text.
    pub async fn run(&self, sql: &str, limit: usize) -> Result<(Grid, usize), String> {
        let (conn, sql, read_only) = (self.conn.clone(), sql.trim().to_string(), self.read_only);
        tauri::async_runtime::spawn_blocking(move || {
            let conn = conn.lock().map_err(|_| "The Oracle connection is unusable after an earlier crash".to_string())?;
            let statements = if is_block(&sql) { vec![sql.clone()] } else { split(&sql) };
            if read_only {
                let writes = ["INSERT", "UPDATE", "DELETE", "MERGE", "CREATE", "DROP", "ALTER", "TRUNCATE", "GRANT", "REVOKE", "BEGIN", "DECLARE", "CALL", "EXEC", "EXECUTE", "RENAME", "COMMENT", "LOCK"];
                if statements.iter().any(|s| writes.contains(&s.split_whitespace().next().unwrap_or("").to_uppercase().as_str())) {
                    return Err("This connection is read-only. Unlock it in the header to change data.".to_string());
                }
                conn.execute("SET TRANSACTION READ ONLY", &[]).map_err(explain)?;
            }
            let result = (|| {
                let (mut shown, mut total, mut affected) = (Grid::default(), 0usize, 0u64);
                for s in &statements {
                    // a lone trailing ; is an error in Oracle, except at the end of a PL/SQL block
                    let text = if is_block(s) { s.as_str() } else { s.trim_end_matches(';') };
                    let mut stmt = conn.statement(text).build().map_err(explain)?;
                    if stmt.is_query() {
                        let rs = stmt.query(&[]).map_err(explain)?;
                        let columns: Vec<String> = rs.column_info().iter().map(|c| c.name().to_string()).collect();
                        let (mut rows, mut n) = (Vec::new(), 0usize);
                        for row in rs {
                            let row = row.map_err(explain)?;
                            n += 1;
                            if rows.len() < limit {
                                rows.push(row.sql_values().iter().map(|v| v.get::<Option<String>>().ok().flatten()).collect());
                            }
                        }
                        (shown, total) = (Grid { columns, rows, affected: 0 }, n);
                    } else {
                        stmt.execute(&[]).map_err(explain)?;
                        affected += stmt.row_count().unwrap_or(0);
                    }
                }
                shown.affected = affected;
                Ok((shown, total))
            })();
            if read_only {
                conn.rollback().ok();
            }
            result
        })
        .await
        .map_err(err)?
    }
}

/// Paging needs Oracle 12c or newer.
pub(super) const PAGE: fn(u32, u32) -> String = |limit, offset| format!("OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY");

pub(super) const OBJECTS: &str = "SELECT object_name, CASE object_type WHEN 'VIEW' THEN 'view' ELSE 'table' END FROM user_objects \
    WHERE object_type IN ('TABLE', 'VIEW') AND object_name NOT LIKE 'BIN$%' ORDER BY object_name";

/// Version, size of the schema's segments in bytes, uptime in seconds (needs access to V$INSTANCE).
pub(super) const INFO: [&str; 3] = [
    "SELECT version FROM product_component_version WHERE ROWNUM = 1",
    "SELECT TO_CHAR(SUM(bytes)) FROM user_segments",
    "SELECT TO_CHAR(ROUND((SYSDATE - startup_time) * 86400)) FROM v$instance",
];

/// `t`: the table name as a quoted literal. Oracle keeps names in upper case unless they were quoted.
pub(super) fn structure(t: &str) -> String {
    format!(
        "SELECT c.column_name, CASE WHEN c.data_type LIKE '%CHAR%' THEN c.data_type || '(' || c.char_length || ')' \
           WHEN c.data_type = 'NUMBER' AND c.data_precision IS NOT NULL THEN 'NUMBER(' || c.data_precision || CASE WHEN c.data_scale > 0 THEN ',' || c.data_scale END || ')' \
           ELSE c.data_type END, CASE c.nullable WHEN 'Y' THEN 'YES' ELSE 'NO' END, c.data_default, \
         CASE WHEN EXISTS (SELECT 1 FROM user_constraints k JOIN user_cons_columns kc ON kc.constraint_name = k.constraint_name \
           WHERE k.constraint_type = 'P' AND k.table_name = c.table_name AND kc.column_name = c.column_name) THEN 'PRIMARY KEY' END \
         FROM user_tab_columns c WHERE c.table_name = {t} ORDER BY c.column_id"
    )
}

pub(super) fn indexes(t: &str) -> String {
    format!(
        "SELECT i.index_name, LISTAGG(ic.column_name, ', ') WITHIN GROUP (ORDER BY ic.column_position), CASE i.uniqueness WHEN 'UNIQUE' THEN 'YES' ELSE 'NO' END \
         FROM user_indexes i JOIN user_ind_columns ic ON ic.index_name = i.index_name WHERE i.table_name = {t} GROUP BY i.index_name, i.uniqueness ORDER BY 1"
    )
}

/// The table's or view's CREATE statement, then its indexes' (the ones Oracle made for keys are included).
pub(super) fn ddl(t: &str) -> String {
    format!(
        "SELECT DBMS_METADATA.GET_DDL(CASE WHEN EXISTS (SELECT 1 FROM user_views WHERE view_name = {t}) THEN 'VIEW' ELSE 'TABLE' END, {t}) FROM dual \
         UNION ALL SELECT DBMS_METADATA.GET_DDL('INDEX', index_name) FROM user_indexes WHERE table_name = {t} AND index_type NOT LIKE 'LOB%'"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plsql_runs_whole_and_sql_splits() {
        assert!(is_block("begin null; end;"));
        assert!(is_block("CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;"));
        assert!(!is_block("CREATE TABLE t (a NUMBER)"));
        assert!(!is_block("SELECT 1 FROM dual"));
        assert_eq!(PAGE(10, 20), "OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY");
    }
}
