use super::{err, port, Opts};
use crate::Conn;
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions};

pub(super) async fn connect(c: &Conn, pw: &str, database: &str, opts: &Opts) -> Result<PgPool, String> {
    let mut o = PgConnectOptions::new()
        .host(&c.host)
        .port(port(&c.port, 5432))
        .username(&c.user)
        .password(pw)
        .application_name("QueryDB");
    if !database.is_empty() {
        o = o.database(database);
    }
    let mut set: Vec<(&str, String)> = Vec::new();
    if let Some(s) = &opts.schema {
        // public stays on the path for shared functions and extensions
        set.push(("search_path", format!("\"{}\",public", s.replace('"', "\"\""))));
    }
    if opts.read_only {
        set.push(("default_transaction_read_only", "on".into()));
    }
    o = o.options(set);
    PgPoolOptions::new().max_connections(1).connect_with(o).await.map_err(err)
}

pub(super) const OBJECTS: &str = "SELECT table_name AS name, CASE table_type WHEN 'VIEW' THEN 'view' ELSE 'table' END AS kind \
    FROM information_schema.tables WHERE table_schema = current_schema() \
    UNION ALL SELECT DISTINCT routine_name, 'function' FROM information_schema.routines WHERE routine_schema = current_schema() \
    ORDER BY 1";

pub(super) const CURRENT_DATABASE: &str = "SELECT current_database()";
pub(super) const DATABASES: &str = "SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY 1";
pub(super) const CURRENT_SCHEMA: &str = "SELECT current_schema()";
pub(super) const SCHEMAS: &str = "SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' ORDER BY 1";

/// Version, size, uptime, TLS (see Db::info).
pub(super) const INFO: [&str; 4] = [
    "SHOW server_version",
    "SELECT pg_database_size(current_database())::text",
    "SELECT extract(epoch FROM now() - pg_postmaster_start_time())::bigint::text",
    "SELECT CASE WHEN ssl THEN version ELSE 'off' END FROM pg_stat_ssl WHERE pid = pg_backend_pid()",
];

/// `t`: the table name as a quoted literal.
// ponytail: columns read from the index definition; expression indexes show the expression
pub(super) fn indexes(t: &str) -> String {
    format!(
        "SELECT indexname AS name, substring(indexdef from '\\((.*)\\)') AS columns, \
         CASE WHEN indexdef LIKE 'CREATE UNIQUE%' THEN 'YES' ELSE 'NO' END AS \"unique\" \
         FROM pg_indexes WHERE schemaname = current_schema() AND tablename = {t} ORDER BY 1"
    )
}

pub(super) fn structure(t: &str) -> String {
    format!(
        "SELECT c.column_name AS name, c.udt_name AS type, c.is_nullable AS nullable, c.column_default AS \"default\", \
         (SELECT string_agg(tc.constraint_type, ', ') FROM information_schema.key_column_usage k \
          JOIN information_schema.table_constraints tc ON tc.constraint_name = k.constraint_name AND tc.table_schema = k.table_schema \
          WHERE k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = c.column_name) AS key \
         FROM information_schema.columns c WHERE c.table_schema = current_schema() AND c.table_name = {t} ORDER BY c.ordinal_position"
    )
}
