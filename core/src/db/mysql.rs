use super::{err, port, Opts};
use crate::Conn;
use sqlx::{
    mysql::{MySqlConnectOptions, MySqlPool, MySqlPoolOptions},
    Executor,
};

pub(super) async fn connect(c: &Conn, pw: &str, database: &str, opts: &Opts) -> Result<MySqlPool, String> {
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
    pool.connect_with(o).await.map_err(err)
}

pub(super) const OBJECTS: &str = "SELECT table_name AS name, CASE table_type WHEN 'VIEW' THEN 'view' ELSE 'table' END AS kind \
    FROM information_schema.tables WHERE table_schema = database() \
    UNION ALL SELECT routine_name, 'function' FROM information_schema.routines WHERE routine_schema = database() \
    ORDER BY 1";

pub(super) const CURRENT_DATABASE: &str = "SELECT database()";
pub(super) const DATABASES: &str = "SELECT schema_name FROM information_schema.schemata ORDER BY 1";

/// Version, size, uptime, TLS (see Db::info).
pub(super) const INFO: [&str; 4] = [
    "SELECT VERSION()",
    "SELECT CAST(SUM(data_length + index_length) AS CHAR) FROM information_schema.tables WHERE table_schema = database()",
    "SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Uptime'",
    "SELECT COALESCE(NULLIF(VARIABLE_VALUE, ''), 'off') FROM performance_schema.session_status WHERE VARIABLE_NAME = 'Ssl_version'",
];

/// `t`: the table name as a quoted literal.
pub(super) fn indexes(t: &str) -> String {
    format!(
        "SELECT index_name AS name, GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ', ') AS columns, \
         IF(MIN(non_unique) = 0, 'YES', 'NO') AS `unique` FROM information_schema.statistics \
         WHERE table_schema = database() AND table_name = {t} GROUP BY index_name ORDER BY index_name"
    )
}

pub(super) fn structure(t: &str) -> String {
    format!(
        "SELECT column_name AS name, column_type AS type, is_nullable AS nullable, column_default AS `default`, column_key AS `key` \
         FROM information_schema.columns WHERE table_schema = database() AND table_name = {t} ORDER BY ordinal_position"
    )
}
