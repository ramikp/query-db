//! SAP HANA over its own protocol (hdbconnect, pure Rust), so nothing needs installing.
use super::{duckdb::split, err, port, Grid};
use crate::Conn;
use hdbconnect_async::{ConnectParamsBuilder, Connection, HdbReturnValue, HdbValue, ServerCerts};
use std::{sync::Arc, time::Duration};

#[derive(Clone)]
pub struct Hana {
    conn: Arc<Connection>,
    read_only: bool,
}

/// `srv` means TLS, verified against the public root certificates (HANA Cloud, port 443).
/// `database` names a tenant database when connecting through the system database; leave it empty otherwise.
pub async fn connect(c: &Conn, pw: &str, database: &str, read_only: bool) -> Result<Hana, String> {
    let _ = rustls::crypto::ring::default_provider().install_default(); // Err: already installed
    let mut b = ConnectParamsBuilder::new();
    b.hostname(match c.host.trim() {
        "" => "localhost",
        h => h,
    })
    .port(port(&c.port, if c.srv { 443 } else { 30015 }))
    .dbuser(if c.user.is_empty() { "SYSTEM" } else { &c.user })
    .password(pw);
    if !database.trim().is_empty() {
        b.dbname(database.trim());
    }
    if c.srv {
        b.tls_with(ServerCerts::RootCertificates);
    }
    let conn = tokio::time::timeout(Duration::from_secs(15), Connection::new(b))
        .await
        .map_err(|_| "Timed out connecting to SAP HANA".to_string())?
        .map_err(err)?;
    conn.set_auto_commit(!read_only).await; // writable: each statement commits, as in the other drivers
    Ok(Hana { conn: Arc::new(conn), read_only })
}

/// SQLScript blocks and stored code hold `;` themselves, so they run whole instead of being split.
fn is_block(sql: &str) -> bool {
    let w: Vec<String> = sql.split_whitespace().take(5).map(str::to_uppercase).collect();
    matches!(w.first().map(String::as_str), Some("DO" | "BEGIN"))
        || (w.first().map(String::as_str) == Some("CREATE") && w.iter().any(|x| ["PROCEDURE", "FUNCTION", "TRIGGER", "LIBRARY"].contains(&x.as_str())))
}

impl Hana {
    /// Runs one or more statements (split on `;` unless SQLScript); the last result set is shown, cut to `limit`.
    /// Read-only connections refuse writes, and roll back whatever else ran, since DDL can't be told from reads by a flag.
    pub async fn run(&self, sql: &str, limit: usize) -> Result<(Grid, usize), String> {
        let statements = if is_block(sql.trim()) { vec![sql.trim().to_string()] } else { split(sql) };
        if self.read_only {
            let writes = ["INSERT", "UPDATE", "DELETE", "UPSERT", "REPLACE", "MERGE", "CREATE", "DROP", "ALTER", "TRUNCATE", "GRANT", "REVOKE", "CALL", "DO", "BEGIN", "RENAME", "COMMENT", "LOCK", "IMPORT", "EXPORT"];
            if statements.iter().any(|s| writes.contains(&s.split_whitespace().next().unwrap_or("").to_uppercase().as_str())) {
                return Err("This connection is read-only. Unlock it in the header to change data.".into());
            }
        }
        let result = self.exec(&statements, limit).await;
        if self.read_only {
            self.conn.rollback().await.ok();
        }
        result
    }

    async fn exec(&self, statements: &[String], limit: usize) -> Result<(Grid, usize), String> {
        let (mut shown, mut total, mut affected) = (Grid::default(), 0usize, 0u64);
        for s in statements {
            for part in self.conn.statement(s).await.map_err(err)? {
                match part {
                    HdbReturnValue::ResultSet(mut rs) => {
                        let columns = rs.metadata().iter().map(|f| f.displayname().to_string()).collect();
                        let (mut rows, mut n) = (Vec::new(), 0usize);
                        while let Some(mut row) = rs.next_row().await.map_err(err)? {
                            n += 1;
                            if rows.len() < limit {
                                rows.push(std::iter::from_fn(|| row.next_value()).map(|v| cell(&v)).collect());
                            }
                        }
                        (shown, total) = (Grid { columns, rows, affected: 0 }, n);
                    }
                    HdbReturnValue::AffectedRows(n) => affected += n.iter().sum::<usize>() as u64,
                    _ => {}
                }
            }
        }
        shown.affected = affected;
        Ok((shown, total))
    }
}

fn cell(v: &HdbValue<'_>) -> Option<String> {
    match v {
        HdbValue::NULL => None,
        other => Some(other.to_string()),
    }
}

pub(super) const OBJECTS: &str = "SELECT TABLE_NAME AS NAME, 'table' AS KIND FROM SYS.TABLES WHERE SCHEMA_NAME = CURRENT_SCHEMA AND IS_USER_DEFINED_TYPE = 'FALSE' \
    UNION ALL SELECT VIEW_NAME, 'view' FROM SYS.VIEWS WHERE SCHEMA_NAME = CURRENT_SCHEMA ORDER BY 1";

/// Version, bytes used on the data disks, uptime in seconds (each needs monitoring rights; None without them).
pub(super) const INFO: [&str; 3] = [
    "SELECT VERSION FROM SYS.M_DATABASE",
    "SELECT TO_VARCHAR(SUM(USED_SIZE)) FROM SYS.M_DISKS WHERE USAGE_TYPE = 'DATA'",
    "SELECT TO_VARCHAR(SECONDS_BETWEEN(START_TIME, CURRENT_TIMESTAMP)) FROM SYS.M_DATABASE",
];

/// `t`: the table or view name as a quoted literal. HANA keeps names in upper case unless they were quoted.
pub(super) fn structure(t: &str) -> String {
    let ty = "DATA_TYPE_NAME || CASE WHEN DATA_TYPE_NAME IN ('VARCHAR', 'NVARCHAR', 'CHAR', 'NCHAR', 'VARBINARY', 'ALPHANUM', 'SHORTTEXT') THEN '(' || TO_VARCHAR(LENGTH) || ')' \
         WHEN DATA_TYPE_NAME = 'DECIMAL' AND SCALE IS NOT NULL THEN '(' || TO_VARCHAR(LENGTH) || ',' || TO_VARCHAR(SCALE) || ')' ELSE '' END";
    format!(
        "SELECT COLUMN_NAME, TYPE_NAME, NULLABLE, DEFAULT_VALUE, KEY FROM (\
           SELECT c.COLUMN_NAME, {ty} AS TYPE_NAME, CASE c.IS_NULLABLE WHEN 'TRUE' THEN 'YES' ELSE 'NO' END AS NULLABLE, c.DEFAULT_VALUE, \
             CASE WHEN EXISTS (SELECT 1 FROM SYS.CONSTRAINTS k WHERE k.SCHEMA_NAME = c.SCHEMA_NAME AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME AND k.IS_PRIMARY_KEY = 'TRUE') \
             THEN 'PRIMARY KEY' ELSE '' END AS KEY, c.POSITION AS POS FROM SYS.TABLE_COLUMNS c WHERE c.SCHEMA_NAME = CURRENT_SCHEMA AND c.TABLE_NAME = {t} \
           UNION ALL SELECT COLUMN_NAME, {ty}, CASE IS_NULLABLE WHEN 'TRUE' THEN 'YES' ELSE 'NO' END, DEFAULT_VALUE, '', POSITION \
             FROM SYS.VIEW_COLUMNS WHERE SCHEMA_NAME = CURRENT_SCHEMA AND VIEW_NAME = {t}) ORDER BY POS"
    )
}

pub(super) fn indexes(t: &str) -> String {
    format!(
        "SELECT i.INDEX_NAME, STRING_AGG(ic.COLUMN_NAME, ', ' ORDER BY ic.POSITION), CASE WHEN i.\"CONSTRAINT\" IN ('UNIQUE', 'PRIMARY KEY', 'NOT NULL UNIQUE') THEN 'YES' ELSE 'NO' END \
         FROM SYS.INDEXES i JOIN SYS.INDEX_COLUMNS ic ON ic.SCHEMA_NAME = i.SCHEMA_NAME AND ic.TABLE_NAME = i.TABLE_NAME AND ic.INDEX_NAME = i.INDEX_NAME \
         WHERE i.SCHEMA_NAME = CURRENT_SCHEMA AND i.TABLE_NAME = {t} GROUP BY i.INDEX_NAME, i.\"CONSTRAINT\" ORDER BY 1"
    )
}

/// Views only: tables have no one-statement definition here (HANA has the GET_OBJECT_DEFINITION procedure for them).
pub(super) fn ddl(t: &str) -> String {
    format!("SELECT DEFINITION FROM SYS.VIEWS WHERE SCHEMA_NAME = CURRENT_SCHEMA AND VIEW_NAME = {t}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlscript_runs_whole() {
        assert!(is_block("do begin select 1 from dummy; end"));
        assert!(is_block("CREATE OR REPLACE PROCEDURE p AS BEGIN SELECT 1 FROM DUMMY; END"));
        assert!(!is_block("CREATE TABLE t (a INT)"));
        assert!(!is_block("SELECT 1 FROM DUMMY"));
    }
}
