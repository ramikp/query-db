//! Neo4j over Bolt, queried with Cypher. Node labels and relationship types are listed like tables
//! (relationship types as `[:TYPE]`); their properties become columns.
use crate::db::{err, port, Grid};
use crate::Conn;
use neo4rs::{query, BoltMap, BoltType, ConfigBuilder, Graph};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};

type Record = HashMap<String, BoltType>;

/// Rows looked at for the Structure view.
const SAMPLE: u32 = 1000;

/// Connects and pings. Returns the driver and the database to use ("neo4j" if none was given).
/// `srv` means TLS (neo4j+s://), which hosted services like Aura need.
pub async fn connect(c: &Conn, pw: &str) -> Result<(Graph, String), String> {
    let host = match c.host.trim() {
        "" => "localhost",
        h => h,
    };
    let scheme = if c.srv { "neo4j+s" } else { "bolt" };
    let db = match c.database.trim() {
        "" => "neo4j",
        d => d,
    };
    let user = if c.user.is_empty() { "neo4j" } else { &c.user };
    let config = ConfigBuilder::default()
        .uri(format!("{scheme}://{host}:{}", port(&c.port, 7687)))
        .user(user)
        .password(pw)
        .db(db)
        .max_connections(2)
        .build()
        .map_err(err)?;
    // the driver retries an unreachable server for a minute
    let graph = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        let graph = Graph::connect(config).await.map_err(err)?;
        run(&graph, db, "RETURN 1", true).await?;
        Ok::<_, String>(graph)
    })
    .await
    .map_err(|_| "Timed out connecting to Neo4j".to_string())??;
    Ok((graph, db.to_string()))
}

/// Runs one statement and returns its records. `read_only` rolls the transaction back, so nothing is kept.
// ponytail: `CALL { … } IN TRANSACTIONS` needs an auto-commit transaction, which this doesn't use.
async fn run(graph: &Graph, db: &str, text: &str, read_only: bool) -> Result<Vec<Record>, String> {
    let mut tx = graph.start_txn_on(db).await.map_err(err)?;
    let mut stream = tx.execute(query(text.trim().trim_end_matches(';'))).await.map_err(err)?;
    let mut records = Vec::new();
    while let Some(row) = stream.next(tx.handle()).await.map_err(err)? {
        records.push(row.to::<Record>().map_err(err)?);
    }
    if read_only { tx.rollback().await } else { tx.commit().await }.map_err(err)?;
    Ok(records)
}

/// Whether the Cypher has a clause that changes something, ignoring strings, quoted names and comments.
/// Only for a clear message: read-only runs are rolled back anyway, which also covers procedures that write.
fn is_write(text: &str) -> bool {
    let mut code = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\'' | '"' | '`' => {
                while let Some(n) = chars.next() {
                    if n == '\\' && c != '`' {
                        chars.next();
                    } else if n == c {
                        break;
                    }
                }
                code.push(' ');
            }
            '/' if chars.peek() == Some(&'/') => while chars.next().is_some_and(|n| n != '\n') {},
            '/' if chars.peek() == Some(&'*') => {
                chars.next();
                let mut last = ' ';
                for n in chars.by_ref() {
                    if last == '*' && n == '/' {
                        break;
                    }
                    last = n;
                }
                code.push(' ');
            }
            _ => code.push(c),
        }
    }
    // `.set`, `:Delete` and `$create` are names, not clauses
    code.split(|c: char| !(c.is_alphanumeric() || "_.:$".contains(c))).any(|word| {
        ["CREATE", "MERGE", "DELETE", "SET", "REMOVE", "DROP", "LOAD", "FOREACH", "ALTER", "GRANT", "REVOKE", "DENY", "START", "STOP"]
            .iter()
            .any(|w| word.eq_ignore_ascii_case(w))
    })
}

fn object(m: &BoltMap) -> Map<String, Value> {
    m.value.iter().map(|(k, v)| (k.value.clone(), value(v))).collect()
}

fn value(v: &BoltType) -> Value {
    use chrono::{DateTime, FixedOffset, NaiveDate, NaiveDateTime, NaiveTime};
    match v {
        BoltType::Null(_) => Value::Null,
        BoltType::String(s) => json!(s.value),
        BoltType::Boolean(b) => json!(b.value),
        BoltType::Integer(i) => json!(i.value),
        BoltType::Float(f) => json!(f.value),
        BoltType::List(l) => l.value.iter().map(value).collect(),
        BoltType::Map(m) => Value::Object(object(m)),
        BoltType::Node(n) => json!({ "id": n.id.value, "labels": n.labels.value.iter().map(value).collect::<Vec<_>>(), "properties": object(&n.properties) }),
        BoltType::Relation(r) => json!({ "id": r.id.value, "type": r.typ.value, "start": r.start_node_id.value, "end": r.end_node_id.value, "properties": object(&r.properties) }),
        BoltType::UnboundedRelation(r) => json!({ "id": r.id.value, "type": r.typ.value, "properties": object(&r.properties) }),
        BoltType::Path(p) => json!({
            "nodes": p.nodes.value.iter().map(value).collect::<Vec<_>>(),
            "relationships": p.rels.value.iter().map(value).collect::<Vec<_>>(),
        }),
        BoltType::Point2D(p) => json!({ "srid": p.sr_id.value, "x": p.x.value, "y": p.y.value }),
        BoltType::Point3D(p) => json!({ "srid": p.sr_id.value, "x": p.x.value, "y": p.y.value, "z": p.z.value }),
        BoltType::Date(d) => NaiveDate::try_from(d).map_or(Value::Null, |d| json!(d.to_string())),
        BoltType::DateTime(d) => DateTime::<FixedOffset>::try_from(d).map_or(Value::Null, |d| json!(d.to_rfc3339())),
        BoltType::DateTimeZoneId(d) => DateTime::<FixedOffset>::try_from(d).map_or(Value::Null, |d| json!(d.to_rfc3339())),
        BoltType::LocalDateTime(d) => NaiveDateTime::try_from(d).map_or(Value::Null, |d| json!(d.to_string())),
        BoltType::LocalTime(t) => json!(NaiveTime::from(t).to_string()),
        BoltType::Time(t) => {
            let (time, offset) = <(NaiveTime, FixedOffset)>::from(t);
            json!(format!("{time}{offset}"))
        }
        other => json!(format!("{other:?}")), // bytes, durations
    }
}

fn cell(v: &BoltType) -> Option<String> {
    match value(v) {
        Value::Null => None,
        Value::String(s) => Some(s),
        other => Some(other.to_string()),
    }
}

/// The driver loses the order of columns, so take it from where each name appears after the last RETURN.
// ponytail: a text search; columns it can't find (RETURN *) go alphabetically.
fn order(mut names: Vec<String>, text: &str) -> Vec<String> {
    let lower = text.to_ascii_lowercase();
    let tail = &text[lower.rfind("return").or_else(|| lower.rfind("yield")).unwrap_or(0)..];
    let edge = |c: Option<char>| c.is_none_or(|c| c.is_whitespace() || ",;`".contains(c));
    let at = |name: &String| {
        tail.match_indices(name.as_str())
            .find(|(i, _)| edge(tail[..*i].chars().next_back()) && edge(tail[i + name.len()..].chars().next()))
            .map_or(usize::MAX, |(i, _)| i)
    };
    names.sort_by_cached_key(|n| (at(n), n.clone()));
    names
}

/// A Cypher statement from the editor: the grid, keeping at most `limit` rows, and how many there were.
pub async fn command(graph: &Graph, db: &str, read_only: bool, text: &str, limit: usize) -> Result<(Grid, usize), String> {
    if read_only && is_write(text) {
        return Err("This connection is read-only. Unlock it in the header to change data.".into());
    }
    let records = run(graph, db, text, read_only).await?;
    let columns = order(records.first().map(|r| r.keys().cloned().collect()).unwrap_or_default(), text);
    let rows = records.iter().take(limit).map(|r| columns.iter().map(|c| r.get(c).and_then(cell)).collect()).collect();
    Ok((Grid { columns, rows, affected: 0 }, records.len()))
}

async fn strings(graph: &Graph, db: &str, text: &str) -> Result<Vec<String>, String> {
    Ok(run(graph, db, text, true).await?.iter().filter_map(|r| r.get("name").and_then(cell)).collect())
}

/// Columns: name, kind ("label" | "relationship").
pub async fn objects(graph: &Graph, db: &str) -> Result<Grid, String> {
    let mut labels = strings(graph, db, "CALL db.labels() YIELD label RETURN label AS name").await?;
    let mut types = strings(graph, db, "CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType AS name").await?;
    labels.sort();
    types.sort();
    let rows = labels
        .into_iter()
        .map(|l| vec![Some(l), Some("label".into())])
        .chain(types.into_iter().map(|t| vec![Some(format!("[:{t}]")), Some("relationship".into())]))
        .collect();
    Ok(Grid { columns: vec!["name".into(), "kind".into()], rows, affected: 0 })
}

/// A listed name → (is a relationship type, MATCH clause binding it to `x`).
fn matching(name: &str) -> (bool, String) {
    let quote = |s: &str| format!("`{}`", s.replace('`', "``"));
    match name.strip_prefix("[:").and_then(|s| s.strip_suffix(']')) {
        Some(t) => (true, format!("MATCH ()-[x:{}]->()", quote(t))),
        None => (false, format!("MATCH (x:{})", quote(name))),
    }
}

/// The id (and for relationships, the two node ids) and properties of what `matching` bound.
fn parts(record: &Record) -> Option<(Vec<(&'static str, i64)>, &BoltMap)> {
    match record.get("x")? {
        BoltType::Node(n) => Some((vec![("<id>", n.id.value)], &n.properties)),
        BoltType::Relation(r) => Some((vec![("<id>", r.id.value), ("<from>", r.start_node_id.value), ("<to>", r.end_node_id.value)], &r.properties)),
        _ => None,
    }
}

fn properties<'a>(records: &'a [Record]) -> BTreeSet<&'a str> {
    records.iter().filter_map(parts).flat_map(|(_, p)| p.value.keys().map(|k| k.value.as_str())).collect()
}

/// A page of nodes or relationships, plus the total count on the first page (see Db::page).
pub async fn page(graph: &Graph, db: &str, name: &str, limit: u32, offset: u32) -> Result<(Grid, Option<String>), String> {
    let (relationship, clause) = matching(name);
    let records = run(graph, db, &format!("{clause} RETURN x SKIP {offset} LIMIT {limit}"), true).await?;
    let names = properties(&records);
    let ids: &[&str] = if relationship { &["<id>", "<from>", "<to>"] } else { &["<id>"] };
    let columns = ids.iter().chain(names.iter()).map(|s| s.to_string()).collect();
    let rows = records
        .iter()
        .filter_map(parts)
        .map(|(ids, props)| {
            let ids = ids.into_iter().map(|(_, v)| Some(v.to_string()));
            ids.chain(names.iter().map(|n| props.value.iter().find(|(k, _)| k.value == *n).and_then(|(_, v)| cell(v)))).collect()
        })
        .collect();
    let total = if offset == 0 {
        run(graph, db, &format!("{clause} RETURN count(x) AS n"), true).await?.first().and_then(|r| r.get("n").and_then(cell))
    } else {
        None
    };
    Ok((Grid { columns, rows, affected: 0 }, total))
}

fn type_name(v: &BoltType) -> &'static str {
    match v {
        BoltType::String(_) => "String",
        BoltType::Boolean(_) => "Boolean",
        BoltType::Integer(_) => "Integer",
        BoltType::Float(_) => "Float",
        BoltType::List(_) => "List",
        BoltType::Date(_) => "Date",
        BoltType::Time(_) | BoltType::LocalTime(_) => "Time",
        BoltType::DateTime(_) | BoltType::LocalDateTime(_) | BoltType::DateTimeZoneId(_) => "DateTime",
        BoltType::Duration(_) => "Duration",
        BoltType::Point2D(_) | BoltType::Point3D(_) => "Point",
        _ => "Other",
    }
}

/// Columns: name, type, nullable, default, key. Neo4j has no schema, so this is what the first rows hold.
pub async fn structure(graph: &Graph, db: &str, name: &str) -> Result<Grid, String> {
    let records = run(graph, db, &format!("{} RETURN x LIMIT {SAMPLE}", matching(name).1), true).await?;
    let mut seen: BTreeMap<&str, (BTreeSet<&str>, usize)> = BTreeMap::new();
    for (key, v) in records.iter().filter_map(parts).flat_map(|(_, p)| p.value.iter()) {
        let entry = seen.entry(&key.value).or_default();
        entry.0.insert(type_name(v));
        entry.1 += 1;
    }
    let rows = seen
        .into_iter()
        .map(|(name, (types, n))| {
            let nullable = if n < records.len() { "YES" } else { "NO" };
            vec![Some(name.to_string()), Some(types.into_iter().collect::<Vec<_>>().join(" | ")), Some(nullable.into()), None, Some(String::new())]
        })
        .collect();
    Ok(Grid { columns: ["name", "type", "nullable", "default", "key"].map(String::from).to_vec(), rows, affected: 0 })
}

/// Columns: name, columns, unique (YES / NO). Needs Neo4j 5.
pub async fn indexes(graph: &Graph, db: &str, name: &str) -> Result<Grid, String> {
    let (relationship, _) = matching(name);
    let label = name.strip_prefix("[:").and_then(|s| s.strip_suffix(']')).unwrap_or(name);
    let entity = if relationship { "RELATIONSHIP" } else { "NODE" };
    let list = |v: &BoltType| value(v).as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect::<Vec<_>>()).unwrap_or_default();
    let records = run(graph, db, "SHOW INDEXES YIELD name, entityType, labelsOrTypes, properties, owningConstraint", true).await?;
    let rows = records
        .iter()
        .filter(|r| r.get("entityType").and_then(cell).as_deref() == Some(entity))
        .filter(|r| r.get("labelsOrTypes").is_some_and(|v| list(v).iter().any(|l| l == label)))
        .map(|r| {
            let unique = if r.get("owningConstraint").and_then(cell).is_some() { "YES" } else { "NO" };
            vec![r.get("name").and_then(cell), r.get("properties").map(|v| list(v).join(", ")), Some(unique.into())]
        })
        .collect();
    Ok(Grid { columns: ["name", "columns", "unique"].map(String::from).to_vec(), rows, affected: 0 })
}

pub async fn version(graph: &Graph, db: &str) -> Option<String> {
    let records = run(graph, db, "CALL dbms.components() YIELD versions RETURN versions[0] AS v", true).await.ok()?;
    records.first()?.get("v").and_then(cell)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_clauses_are_spotted() {
        for q in ["CREATE (n)", "match (n) detach delete n", "MATCH (n)\nSET n.a = 1", "MERGE (:A)", "DROP INDEX i", "LOAD CSV FROM 'x' AS r RETURN r"] {
            assert!(is_write(q), "{q}");
        }
        for q in ["MATCH (n) RETURN n", "MATCH (n:Set) WHERE n.delete = 'CREATE' RETURN n.`drop`", "// create\nRETURN $set /* merge */", "RETURN 'it\\'s set'"] {
            assert!(!is_write(q), "{q}");
        }
    }

    #[test]
    fn columns_follow_the_return_clause() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(order(names(&["age", "n", "n.name"]), "MATCH (n) RETURN n.name, age, n;"), names(&["n.name", "age", "n"]));
        assert_eq!(order(names(&["b", "a"]), "MATCH (n) RETURN *"), names(&["a", "b"]));
    }

    #[test]
    fn listed_names_become_patterns() {
        assert_eq!(matching("Pe`rson"), (false, "MATCH (x:`Pe``rson`)".into()));
        assert_eq!(matching("[:KNOWS]"), (true, "MATCH ()-[x:`KNOWS`]->()".into()));
    }

    // Runs only when QUERYDB_NEO4J_PASSWORD is set, against localhost:7687. Writes nothing.
    #[tokio::test]
    async fn against_a_real_server() {
        let Ok(pw) = std::env::var("QUERYDB_NEO4J_PASSWORD") else { return };
        let c = Conn { id: "t".into(), name: "t".into(), driver: "neo4j".into(), kind: String::new(), tags: vec![],
            host: String::new(), port: String::new(), user: String::new(), database: String::new(), srv: false, tls: String::new(), ca_cert: String::new(), last_used: None, folder: String::new() };
        let (g, db) = connect(&c, &pw).await.unwrap();
        let (grid, n) = command(&g, &db, true, "UNWIND [1, 2] AS x RETURN x, 'a' AS y, date('2026-01-02') AS d", 1).await.unwrap();
        assert_eq!((grid.columns, n), (vec!["x".to_string(), "y".into(), "d".into()], 2));
        assert_eq!(grid.rows, [[Some("1".into()), Some("a".into()), Some("2026-01-02".into())]]);
        assert!(command(&g, &db, true, "CREATE (:Nope)", 1).await.is_err());
        for o in objects(&g, &db).await.unwrap().rows.iter().take(2) {
            let name = o[0].as_deref().unwrap();
            page(&g, &db, name, 5, 0).await.unwrap();
            structure(&g, &db, name).await.unwrap();
            indexes(&g, &db, name).await.unwrap();
        }
        assert!(version(&g, &db).await.is_some());
    }
}
