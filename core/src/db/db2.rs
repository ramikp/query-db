//! IBM Db2 over ODBC. QueryDB carries its own ODBC driver manager (unixODBC on macOS and Linux, the system's on
//! Windows), so all a machine needs is IBM's driver: the free "IBM Data Server Driver for ODBC and CLI" (clidriver).
//! The driver is synchronous, so each run goes to a blocking thread behind a mutex, like duckdb.rs.
use super::{duckdb::split, err, port, Grid};
use crate::Conn;
use odbc_api::{Connection, ConnectionOptions, Cursor, Environment, ResultSetMetadata};
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Clone)]
pub struct Db2 {
    conn: Arc<Mutex<Connection<'static>>>,
    read_only: bool,
}

fn env() -> Result<&'static Environment, String> {
    static ENV: OnceLock<Environment> = OnceLock::new();
    if ENV.get().is_none() {
        ENV.set(Environment::new().map_err(err)?).ok();
    }
    ENV.get().ok_or_else(|| "Couldn't start ODBC".to_string())
}

/// The driver to load: IBM's registered name on Windows or where it is registered, else the library in
/// the usual unpacked clidriver folders (or the one DB2_CLI_DRIVER_INSTALL_PATH names).
fn driver() -> String {
    let lib = if cfg!(target_os = "macos") { "libdb2.dylib" } else { "libdb2.so" };
    let home = std::env::var("HOME").unwrap_or_default();
    let mut dirs = vec![];
    if let Ok(p) = std::env::var("DB2_CLI_DRIVER_INSTALL_PATH") {
        dirs.push(format!("{p}/lib"));
    }
    dirs.extend([format!("{home}/clidriver/lib"), "/opt/ibm/db2/clidriver/lib".into(), "/opt/ibm/clidriver/lib".into(), "/usr/local/clidriver/lib".into()]);
    dirs.into_iter().map(|d| format!("{d}/{lib}")).find(|p| std::path::Path::new(p).exists()).unwrap_or_else(|| "IBM DB2 ODBC DRIVER".into())
}

const MISSING_DRIVER: &str = "QueryDB couldn't load IBM's Db2 driver. Install the free \"IBM Data Server Driver for ODBC and CLI\" \
    (ibm.com/support, search for \"Db2 driver\"), unzip it to ~/clidriver (or set DB2_CLI_DRIVER_INSTALL_PATH), and try again.";

fn explain(e: odbc_api::Error) -> String {
    let m = e.to_string();
    if m.contains("IM002") || m.contains("IM003") || m.contains("libdb2") { format!("{MISSING_DRIVER}\n\n{m}") } else { m }
}

/// `database` is the Db2 database name (e.g. SAMPLE); `srv` means an SSL connection.
pub async fn connect(c: &Conn, pw: &str, database: &str, read_only: bool) -> Result<Db2, String> {
    let host = match c.host.trim() {
        "" => "localhost",
        h => h,
    };
    let user = if c.user.is_empty() { "db2inst1" } else { &c.user };
    let ssl = if c.srv { "SECURITY=SSL;" } else { "" };
    let cs = format!("DRIVER={{{}}};HOSTNAME={host};PORT={};DATABASE={};PROTOCOL=TCPIP;UID={user};PWD={{{}}};{ssl}", driver(), port(&c.port, 50000), database.trim(), pw.replace('}', "}}"));
    tauri::async_runtime::spawn_blocking(move || {
        let conn = env()?.connect_with_connection_string(&cs, ConnectionOptions::default()).map_err(explain)?;
        conn.set_autocommit(!read_only).map_err(explain)?; // writable: each statement commits, as in the other drivers
        Ok(Db2 { conn: Arc::new(Mutex::new(conn)), read_only })
    })
    .await
    .map_err(err)?
}

impl Db2 {
    /// Runs one or more statements (split on `;`); the last one that returned rows is shown, cut to `limit`.
    /// Db2 has no read-only switch, so read-only connections refuse writes and roll back whatever else ran.
    pub async fn run(&self, sql: &str, limit: usize) -> Result<(Grid, usize), String> {
        let (conn, sql, read_only) = (self.conn.clone(), sql.to_string(), self.read_only);
        tauri::async_runtime::spawn_blocking(move || {
            let conn = conn.lock().map_err(|_| "The Db2 connection is unusable after an earlier crash".to_string())?;
            let statements = split(&sql);
            if read_only {
                let writes = ["INSERT", "UPDATE", "DELETE", "MERGE", "CREATE", "DROP", "ALTER", "TRUNCATE", "GRANT", "REVOKE", "CALL", "RENAME", "COMMENT", "LOCK", "REORG"];
                if statements.iter().any(|s| writes.contains(&s.split_whitespace().next().unwrap_or("").to_uppercase().as_str())) {
                    return Err("This connection is read-only. Unlock it in the header to change data.".to_string());
                }
            }
            let result = (|| {
                let (mut shown, mut total, mut affected) = (Grid::default(), 0usize, 0u64);
                for s in &statements {
                    let mut stmt = conn.prepare(s).map_err(explain)?;
                    let fetched = stmt
                        .execute(())
                        .map_err(explain)?
                        .map(|mut cursor| -> Result<(Vec<String>, Vec<Vec<Option<String>>>, usize), String> {
                            let names = cursor.column_names().map_err(explain)?.collect::<Result<Vec<String>, _>>().map_err(explain)?;
                            let (mut rows, mut n, mut buf) = (Vec::new(), 0usize, Vec::new());
                            while let Some(mut row) = cursor.next_row().map_err(explain)? {
                                n += 1;
                                if rows.len() < limit {
                                    let mut cells = Vec::with_capacity(names.len());
                                    for i in 1..=names.len() {
                                        let present = row.get_text(i as u16, &mut buf).map_err(explain)?;
                                        cells.push(present.then(|| String::from_utf8_lossy(&buf).into_owned()));
                                    }
                                    rows.push(cells);
                                }
                            }
                            Ok((names, rows, n))
                        })
                        .transpose()?;
                    match fetched {
                        Some((columns, rows, n)) => (shown, total) = (Grid { columns, rows, affected: 0 }, n),
                        None => affected += stmt.row_count().ok().flatten().unwrap_or(0) as u64,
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

pub(super) fn page(limit: u32, offset: u32) -> String {
    format!("OFFSET {offset} ROWS FETCH FIRST {limit} ROWS ONLY")
}

pub(super) const OBJECTS: &str = "SELECT TABNAME, CASE TYPE WHEN 'V' THEN 'view' ELSE 'table' END FROM SYSCAT.TABLES \
    WHERE TABSCHEMA = CURRENT SCHEMA AND TYPE IN ('T', 'V') ORDER BY TABNAME";

/// The service level, e.g. "DB2 v11.5.8.0".
pub(super) const INFO: [&str; 1] = ["SELECT SERVICE_LEVEL FROM SYSIBMADM.ENV_INST_INFO"];

/// `t`: the table name as a quoted literal. Db2 keeps names in upper case unless they were quoted.
pub(super) fn structure(t: &str) -> String {
    format!(
        "SELECT COLNAME, TYPENAME || CASE WHEN TYPENAME IN ('VARCHAR', 'CHARACTER', 'VARGRAPHIC', 'GRAPHIC', 'BINARY', 'VARBINARY') THEN '(' || RTRIM(CHAR(LENGTH)) || ')' \
           WHEN TYPENAME = 'DECIMAL' THEN '(' || RTRIM(CHAR(LENGTH)) || ',' || RTRIM(CHAR(SCALE)) || ')' ELSE '' END, \
         CASE NULLS WHEN 'Y' THEN 'YES' ELSE 'NO' END, DEFAULT, CASE WHEN KEYSEQ IS NOT NULL THEN 'PRIMARY KEY' ELSE '' END \
         FROM SYSCAT.COLUMNS WHERE TABSCHEMA = CURRENT SCHEMA AND TABNAME = {t} ORDER BY COLNO"
    )
}

pub(super) fn indexes(t: &str) -> String {
    format!(
        "SELECT INDNAME, REPLACE(REPLACE(SUBSTR(COLNAMES, 2), '+', ', '), '-', ', '), CASE UNIQUERULE WHEN 'D' THEN 'NO' ELSE 'YES' END \
         FROM SYSCAT.INDEXES WHERE TABSCHEMA = CURRENT SCHEMA AND TABNAME = {t} ORDER BY INDNAME"
    )
}

/// Views only: Db2 keeps their text, but rebuilding a table needs the db2look tool.
pub(super) fn ddl(t: &str) -> String {
    format!("SELECT TEXT FROM SYSCAT.VIEWS WHERE VIEWSCHEMA = CURRENT SCHEMA AND VIEWNAME = {t}")
}

#[cfg(test)]
mod tests {
    #[test]
    fn paging_and_driver_lookup() {
        assert_eq!(super::page(10, 20), "OFFSET 20 ROWS FETCH FIRST 10 ROWS ONLY");
        assert!(!super::driver().is_empty());
    }
}
