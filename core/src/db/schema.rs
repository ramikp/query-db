//! What's on the server: objects, columns, indexes, databases, schemas, server info.
use super::{err, mongo, mysql, neo4j, postgres, sqlite, Db, Grid};

/// The first column of every row, NULLs skipped.
fn first(g: Grid) -> Vec<String> {
    g.rows.into_iter().filter_map(|r| r.into_iter().next().flatten()).collect()
}

impl Db {
    fn literal(&self, s: &str) -> String {
        let s = s.replace('\'', "''");
        match self {
            Db::My(_) => format!("'{}'", s.replace('\\', "\\\\")),
            _ => format!("'{s}'"),
        }
    }

    /// Columns: name, kind (table | view | function | collection)
    pub async fn objects(&self) -> Result<Grid, String> {
        match self {
            Db::Mongo(c, db) => return mongo::objects(c, db).await,
            Db::Neo(g, db, _) => return neo4j::objects(g, db).await,
            _ => {}
        }
        self.query(match self {
            Db::Pg(_) => postgres::OBJECTS,
            Db::My(_) => mysql::OBJECTS,
            Db::Lite(_) => sqlite::OBJECTS,
            Db::Mongo(..) | Db::Neo(..) => unreachable!(),
        })
        .await
    }

    /// The database in use and the others on the server, for switching. SQLite has just its file: both empty.
    pub async fn databases(&self) -> Result<(Option<String>, Vec<String>), String> {
        let (current, all) = match self {
            Db::Mongo(c, db) => return Ok((Some(db.clone()), c.list_database_names().await.map_err(err)?)),
            Db::Pg(_) => (postgres::CURRENT_DATABASE, postgres::DATABASES),
            Db::My(_) => (mysql::CURRENT_DATABASE, mysql::DATABASES),
            Db::Lite(_) => return Ok((None, vec![])),
            Db::Neo(_, db, _) => return Ok((Some(db.clone()), vec![])), // no switching yet
        };
        Ok((first(self.query(current).await?).pop(), first(self.query(all).await?)))
    }

    /// Version, size in bytes and uptime in seconds. Whatever the server won't say (no rights, SQLite uptime) is None.
    /// Version, size (bytes), uptime (seconds), and this session's TLS: the protocol (e.g. TLSv1.3), "off", or None
    /// where the server won't say (SQLite: a local file; MongoDB: commands.rs can't ask the driver).
    pub async fn info(&self) -> [Option<String>; 4] {
        match self {
            Db::Pg(_) => self.scalars(postgres::INFO).await,
            Db::My(_) => self.scalars(mysql::INFO).await,
            Db::Lite(_) => {
                let [version, size] = self.scalars(sqlite::INFO).await;
                [version, size, None, None]
            }
            Db::Mongo(c, db) => {
                let [v, s, u] = mongo::info(c, db).await;
                [v, s, u, None]
            }
            Db::Neo(g, db, _) => [neo4j::version(g, db).await, None, None, None],
        }
    }

    /// One value per query, run in order on the single connection.
    async fn scalars<const N: usize>(&self, sql: [&str; N]) -> [Option<String>; N] {
        let mut out = [const { None }; N];
        for (o, q) in out.iter_mut().zip(sql) {
            *o = self.scalar(q).await;
        }
        out
    }

    /// Postgres: the schema in use and the user-visible ones. Other databases have no schema switching: both empty.
    pub async fn schemas(&self) -> Result<(Option<String>, Vec<String>), String> {
        if !matches!(self, Db::Pg(_)) {
            return Ok((None, vec![]));
        }
        Ok((first(self.query(postgres::CURRENT_SCHEMA).await?).pop(), first(self.query(postgres::SCHEMAS).await?)))
    }

    /// Columns: name, columns, unique (YES / NO)
    pub async fn indexes(&self, table: &str) -> Result<Grid, String> {
        match self {
            Db::Mongo(c, db) => return mongo::indexes(c, db, table).await,
            Db::Neo(g, db, _) => return neo4j::indexes(g, db, table).await,
            _ => {}
        }
        let t = self.literal(table);
        self.query(&match self {
            Db::Pg(_) => postgres::indexes(&t),
            Db::My(_) => mysql::indexes(&t),
            Db::Lite(_) => sqlite::indexes(&t),
            Db::Mongo(..) | Db::Neo(..) => unreachable!(),
        })
        .await
    }

    /// Columns: name, type, nullable, default, key
    pub async fn structure(&self, table: &str) -> Result<Grid, String> {
        match self {
            Db::Mongo(c, db) => return mongo::structure(c, db, table).await,
            Db::Neo(g, db, _) => return neo4j::structure(g, db, table).await,
            _ => {}
        }
        let t = self.literal(table);
        self.query(&match self {
            Db::Pg(_) => postgres::structure(&t),
            Db::My(_) => mysql::structure(&t),
            Db::Lite(_) => sqlite::structure(&t),
            Db::Mongo(..) | Db::Neo(..) => unreachable!(),
        })
        .await
    }
}
