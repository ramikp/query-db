use super::{err, Opts};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};

/// `database` is the file path.
pub(super) async fn connect(database: &str, opts: &Opts) -> Result<SqlitePool, String> {
    let path = match database.strip_prefix("~/") {
        Some(rest) => format!("{}/{rest}", std::env::var("HOME").unwrap_or_default()),
        None => database.to_string(),
    };
    let o = SqliteConnectOptions::new().filename(path).read_only(opts.read_only);
    SqlitePoolOptions::new().max_connections(1).connect_with(o).await.map_err(err)
}

pub(super) const OBJECTS: &str = "SELECT name, type AS kind FROM sqlite_master \
    WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name";

/// Version and size. A local file has no uptime or TLS.
pub(super) const INFO: [&str; 2] = [
    "SELECT sqlite_version()",
    "SELECT CAST(page_count * page_size AS TEXT) FROM pragma_page_count(), pragma_page_size()",
];

/// `t`: the table name as a quoted literal.
pub(super) fn indexes(t: &str) -> String {
    format!(
        "SELECT il.name, (SELECT group_concat(ii.name, ', ') FROM pragma_index_info(il.name) ii) AS columns, \
         CASE il.\"unique\" WHEN 1 THEN 'YES' ELSE 'NO' END AS \"unique\" FROM pragma_index_list({t}) il ORDER BY 1"
    )
}

pub(super) fn structure(t: &str) -> String {
    format!(
        "SELECT name, type, CASE \"notnull\" WHEN 1 THEN 'NO' ELSE 'YES' END AS nullable, dflt_value AS \"default\", \
         CASE WHEN pk > 0 THEN 'PRIMARY KEY' ELSE '' END AS key FROM pragma_table_info({t})"
    )
}
