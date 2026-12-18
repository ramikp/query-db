//! Microsoft SQL Server and Azure SQL over TDS (tiberius). One connection behind a mutex, like the other pools.
use super::{err, port, Grid};
use crate::Conn;
use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use std::{sync::Arc, time::Duration};
use tiberius::{AuthMethod, Client, ColumnData, Config, FromSql};
use tokio::{net::TcpStream, sync::Mutex};
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

#[derive(Clone)]
pub struct Mssql {
    client: Arc<Mutex<Client<Compat<TcpStream>>>>,
    read_only: bool,
}

/// `srv` means "trust the server certificate", which a local or self-signed server needs: the link is
/// always encrypted, but its certificate is only checked when this is off.
pub async fn connect(c: &Conn, pw: &str, database: &str, read_only: bool) -> Result<Mssql, String> {
    let mut cfg = Config::new();
    cfg.host(match c.host.trim() {
        "" => "localhost",
        h => h,
    });
    cfg.port(port(&c.port, 1433));
    cfg.authentication(AuthMethod::sql_server(if c.user.is_empty() { "sa" } else { &c.user }, pw));
    cfg.application_name("QueryDB");
    if !database.trim().is_empty() {
        cfg.database(database.trim());
    }
    if c.srv {
        cfg.trust_cert();
    }
    let client = tokio::time::timeout(Duration::from_secs(10), async {
        let tcp = TcpStream::connect(cfg.get_addr()).await.map_err(err)?;
        tcp.set_nodelay(true).ok();
        Client::connect(cfg, tcp.compat_write()).await.map_err(err)
    })
    .await
    .map_err(|_| "Timed out connecting to SQL Server".to_string())??;
    Ok(Mssql { client: Arc::new(Mutex::new(client)), read_only })
}

impl Mssql {
    /// Runs a batch; the last result set that returned rows is kept, cut to `limit`. A lone INSERT, UPDATE, DELETE
    /// or MERGE reports its row count instead. Read-only connections run inside a transaction that is rolled back.
    // ponytail: an empty result set comes back without column names.
    pub async fn run(&self, sql: &str, limit: usize) -> Result<(Grid, usize), String> {
        let verb = sql.split_whitespace().next().unwrap_or("").to_uppercase();
        let dml = ["INSERT", "UPDATE", "DELETE", "MERGE"].contains(&verb.as_str());
        let mut c = self.client.lock().await;
        if self.read_only {
            if dml || ["CREATE", "DROP", "ALTER", "TRUNCATE", "GRANT", "REVOKE", "EXEC", "EXECUTE"].contains(&verb.as_str()) {
                return Err("This connection is read-only. Unlock it in the header to change data.".into());
            }
            // XACT_ABORT rolls everything back if a statement fails; the trailing ROLLBACK covers the rest
            let batch = format!("SET XACT_ABORT ON; BEGIN TRAN;\n{sql}\n;IF @@TRANCOUNT > 0 ROLLBACK;");
            return grid(c.simple_query(batch).await.map_err(err)?.into_results().await.map_err(err)?, limit);
        }
        if dml {
            let affected = c.execute(sql, &[]).await.map_err(err)?.total();
            return Ok((Grid { affected, ..Grid::default() }, 0));
        }
        grid(c.simple_query(sql).await.map_err(err)?.into_results().await.map_err(err)?, limit)
    }
}

fn grid(sets: Vec<Vec<tiberius::Row>>, limit: usize) -> Result<(Grid, usize), String> {
    let Some(rows) = sets.into_iter().rev().find(|s| !s.is_empty()) else { return Ok((Grid::default(), 0)) };
    let n = rows.len();
    let columns = rows[0].columns().iter().map(|c| c.name().to_string()).collect();
    let rows = rows.into_iter().take(limit).map(|r| r.into_iter().map(|d| show(&d)).collect()).collect();
    Ok((Grid { columns, rows, affected: 0 }, n))
}

/// One cell as text. Binary shows as 0x…, dates as dates.
fn show(d: &ColumnData<'static>) -> Option<String> {
    match d {
        ColumnData::U8(v) => v.map(|n| n.to_string()),
        ColumnData::I16(v) => v.map(|n| n.to_string()),
        ColumnData::I32(v) => v.map(|n| n.to_string()),
        ColumnData::I64(v) => v.map(|n| n.to_string()),
        ColumnData::F32(v) => v.map(|n| n.to_string()),
        ColumnData::F64(v) => v.map(|n| n.to_string()),
        ColumnData::Bit(v) => v.map(|b| if b { "1" } else { "0" }.to_string()),
        ColumnData::String(v) => v.as_ref().map(|s| s.to_string()),
        ColumnData::Guid(v) => v.map(|g| g.to_string().to_uppercase()),
        ColumnData::Binary(v) => v.as_ref().map(|b| format!("0x{}", b.iter().map(|x| format!("{x:02X}")).collect::<String>())),
        ColumnData::Numeric(v) => v.map(|n| n.to_string()),
        ColumnData::Xml(v) => v.as_ref().map(|x| x.to_string()),
        ColumnData::DateTime(_) | ColumnData::SmallDateTime(_) | ColumnData::DateTime2(_) => NaiveDateTime::from_sql(d).ok().flatten().map(|t| t.to_string()),
        ColumnData::Date(_) => NaiveDate::from_sql(d).ok().flatten().map(|t| t.to_string()),
        ColumnData::Time(_) => NaiveTime::from_sql(d).ok().flatten().map(|t| t.to_string()),
        ColumnData::DateTimeOffset(_) => DateTime::<Utc>::from_sql(d).ok().flatten().map(|t| t.to_string()),
    }
}

pub(super) const OBJECTS: &str = "SELECT name, CASE type WHEN 'V' THEN 'view' ELSE 'table' END FROM sys.objects \
    WHERE type IN ('U', 'V') AND is_ms_shipped = 0 AND schema_id = SCHEMA_ID() ORDER BY name";
pub(super) const CURRENT_DATABASE: &str = "SELECT DB_NAME()";
pub(super) const DATABASES: &str = "SELECT name FROM sys.databases WHERE HAS_DBACCESS(name) = 1 ORDER BY name";

/// Version, size in bytes, uptime in seconds (needs VIEW SERVER STATE), and whether this session is encrypted.
pub(super) const INFO: [&str; 4] = [
    "SELECT CAST(SERVERPROPERTY('ProductVersion') AS varchar(50))",
    "SELECT CAST(SUM(CAST(size AS bigint)) * 8192 AS varchar(30)) FROM sys.database_files",
    "SELECT CAST(DATEDIFF(SECOND, sqlserver_start_time, SYSDATETIME()) AS varchar(30)) FROM sys.dm_os_sys_info",
    "SELECT CASE encrypt_option WHEN 'TRUE' THEN 'TLS' ELSE 'off' END FROM sys.dm_exec_connections WHERE session_id = @@SPID",
];

/// The object id of table `t` (a quoted literal) in the default schema.
fn object(t: &str) -> String {
    format!("OBJECT_ID(QUOTENAME(SCHEMA_NAME()) + '.' + QUOTENAME({t}))")
}

pub(super) fn structure(t: &str) -> String {
    let o = object(t);
    format!(
        "SELECT c.name, CASE \
           WHEN ty.name IN ('varchar', 'nvarchar', 'char', 'nchar', 'varbinary', 'binary') THEN ty.name + '(' + CASE WHEN c.max_length = -1 THEN 'max' \
             WHEN ty.name LIKE 'n%' THEN CAST(c.max_length / 2 AS varchar(10)) ELSE CAST(c.max_length AS varchar(10)) END + ')' \
           WHEN ty.name IN ('decimal', 'numeric') THEN ty.name + '(' + CAST(c.precision AS varchar(10)) + ',' + CAST(c.scale AS varchar(10)) + ')' \
           ELSE ty.name END, \
         CASE c.is_nullable WHEN 1 THEN 'YES' ELSE 'NO' END, OBJECT_DEFINITION(c.default_object_id), \
         CASE WHEN EXISTS (SELECT 1 FROM sys.index_columns ic JOIN sys.indexes i ON i.object_id = ic.object_id AND i.index_id = ic.index_id \
           WHERE i.is_primary_key = 1 AND ic.object_id = c.object_id AND ic.column_id = c.column_id) THEN 'PRIMARY KEY' ELSE '' END \
         FROM sys.columns c JOIN sys.types ty ON ty.user_type_id = c.user_type_id WHERE c.object_id = {o} ORDER BY c.column_id"
    )
}

pub(super) fn indexes(t: &str) -> String {
    let o = object(t);
    format!(
        "SELECT i.name, STUFF((SELECT ', ' + c.name FROM sys.index_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id \
           WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0 ORDER BY ic.key_ordinal FOR XML PATH('')), 1, 2, ''), \
         CASE i.is_unique WHEN 1 THEN 'YES' ELSE 'NO' END FROM sys.indexes i WHERE i.object_id = {o} AND i.name IS NOT NULL ORDER BY i.name"
    )
}

/// Views only: SQL Server keeps their text, but has no statement that rebuilds a table.
pub(super) fn ddl(t: &str) -> String {
    format!("SELECT OBJECT_DEFINITION({})", object(t))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_become_text() {
        assert_eq!(show(&ColumnData::I32(Some(7))).as_deref(), Some("7"));
        assert_eq!(show(&ColumnData::I32(None)), None);
        assert_eq!(show(&ColumnData::Bit(Some(true))).as_deref(), Some("1"));
        assert_eq!(show(&ColumnData::String(Some("hi".into()))).as_deref(), Some("hi"));
        assert_eq!(show(&ColumnData::Binary(Some(vec![0, 255].into()))).as_deref(), Some("0x00FF"));
    }
}
