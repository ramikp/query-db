//! MongoDB: documents become grid rows and top-level fields become columns,
//! so the workspace shows them like any other table.
use crate::db::{err, port, Grid};
use crate::Conn;
use futures_util::TryStreamExt;
use mongodb::{
    bson::{doc, Bson, Document},
    options::{ClientOptions, Credential},
    results::CollectionType,
    Client,
};
use std::time::Duration;

/// Connects and pings. Returns the client and the database to browse ("test" if none was given).
/// Credentials go through the options, not the URI, so passwords never need URL-encoding.
/// With no database in the URI, the driver authenticates against "admin" (MongoDB's default).
pub async fn connect(c: &Conn, pw: &str) -> Result<(Client, String), String> {
    let host = match c.host.trim() {
        "" => "localhost",
        h => h,
    };
    let uri = if c.srv {
        format!("mongodb+srv://{host}")
    } else {
        format!("mongodb://{host}:{}", port(&c.port, 27017))
    };
    let mut o = ClientOptions::parse(&uri).await.map_err(err)?;
    if !c.user.is_empty() {
        o.credential = Some(Credential::builder().username(c.user.clone()).password(pw.to_string()).build());
    }
    o.app_name = Some("QueryDB".into());
    o.server_selection_timeout = Some(Duration::from_secs(10));
    let client = Client::with_options(o).map_err(err)?;
    client.database("admin").run_command(doc! { "ping": 1 }).await.map_err(err)?;
    let db = if c.database.trim().is_empty() { "test".into() } else { c.database.trim().to_string() };
    Ok((client, db))
}

/// One cell: strings as-is, ids and dates readable, nested objects/arrays as relaxed extended JSON.
fn cell(b: &Bson) -> Option<String> {
    Some(match b {
        Bson::Null | Bson::Undefined => return None,
        Bson::String(s) => s.clone(),
        Bson::ObjectId(o) => o.to_hex(),
        Bson::DateTime(d) => d.try_to_rfc3339_string().unwrap_or_else(|_| d.to_string()),
        Bson::Boolean(v) => v.to_string(),
        Bson::Int32(v) => v.to_string(),
        Bson::Int64(v) => v.to_string(),
        Bson::Double(v) => v.to_string(),
        Bson::Decimal128(v) => v.to_string(),
        other => other.clone().into_relaxed_extjson().to_string(),
    })
}

/// Documents → grid. Columns are every top-level field, in order of first appearance (so `_id` leads).
pub fn grid(docs: &[Document]) -> Grid {
    let mut columns: Vec<String> = Vec::new();
    for d in docs {
        for k in d.keys() {
            if !columns.iter().any(|c| c == k) {
                columns.push(k.clone());
            }
        }
    }
    let rows = docs.iter().map(|d| columns.iter().map(|c| d.get(c).and_then(cell)).collect()).collect();
    Grid { columns, rows, affected: 0 }
}

/// Parses user-typed JSON (extended JSON allowed, e.g. {"_id": {"$oid": "…"}}) into a document.
fn parse_doc(text: &str) -> Result<Document, String> {
    let v: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("Not valid JSON: {e}"))?;
    match Bson::try_from(v).map_err(err)? {
        Bson::Document(d) => Ok(d),
        _ => Err("Expected a JSON object, like { \"plan\": \"pro\" }".into()),
    }
}

/// Runs a database command written as JSON, e.g. {"find": "users", "filter": {"plan": "pro"}}.
/// Commands that return a cursor (find, aggregate) show their documents; others show the reply.
pub async fn command(client: &Client, db: &str, text: &str) -> Result<Grid, String> {
    let mut cmd = parse_doc(text.trim())?;
    if cmd.contains_key("aggregate") && !cmd.contains_key("cursor") {
        cmd.insert("cursor", Document::new()); // the server requires it for aggregate
    }
    let reply = client.database(db).run_command(cmd).await.map_err(err)?;
    if let Ok(batch) = reply.get_document("cursor").and_then(|c| c.get_array("firstBatch")) {
        let docs: Vec<Document> = batch.iter().filter_map(|b| b.as_document().cloned()).collect();
        return Ok(grid(&docs));
    }
    let mut g = grid(std::slice::from_ref(&reply));
    // insert / update / delete report how many documents they touched as "n"
    g.affected = reply.get_i32("n").map(|n| n as u64).or_else(|_| reply.get_i64("n").map(|n| n as u64)).unwrap_or(0);
    Ok(g)
}

/// Columns: name, kind ("collection" | "view").
pub async fn objects(client: &Client, db: &str) -> Result<Grid, String> {
    let specs: Vec<_> = client.database(db).list_collections().await.map_err(err)?.try_collect().await.map_err(err)?;
    let mut rows: Vec<Vec<Option<String>>> = specs
        .into_iter()
        .filter(|s| !s.name.starts_with("system."))
        .map(|s| {
            let kind = if matches!(s.collection_type, CollectionType::View) { "view" } else { "collection" };
            vec![Some(s.name), Some(kind.into())]
        })
        .collect();
    rows.sort();
    Ok(Grid { columns: vec!["name".into(), "kind".into()], rows, affected: 0 })
}

/// A page of documents, plus the total count on the first page (see Db::page).
pub async fn page(client: &Client, db: &str, coll: &str, limit: u32, offset: u32) -> Result<(Grid, Option<String>), String> {
    let c = client.database(db).collection::<Document>(coll);
    let find = async { c.find(doc! {}).skip(offset as u64).limit(limit as i64).await?.try_collect::<Vec<Document>>().await };
    let count = async { if offset == 0 { c.count_documents(doc! {}).await.ok() } else { None } };
    let (docs, total) = futures_util::future::join(find, count).await;
    Ok((grid(&docs.map_err(err)?), total.map(|n| n.to_string())))
}

fn type_name(b: &Bson) -> &'static str {
    match b {
        Bson::String(_) => "string",
        Bson::Int32(_) => "int",
        Bson::Int64(_) => "long",
        Bson::Double(_) => "double",
        Bson::Decimal128(_) => "decimal",
        Bson::Boolean(_) => "bool",
        Bson::DateTime(_) => "date",
        Bson::ObjectId(_) => "objectId",
        Bson::Document(_) => "object",
        Bson::Array(_) => "array",
        Bson::Null => "null",
        Bson::Binary(_) => "binary",
        _ => "other",
    }
}

/// Collections have no fixed schema, so describe a random sample of up to 100 documents:
/// each top-level field, the types seen, and how many sampled documents have it.
pub async fn structure(client: &Client, db: &str, coll: &str) -> Result<Grid, String> {
    let c = client.database(db).collection::<Document>(coll);
    let docs: Vec<Document> = c.aggregate([doc! { "$sample": { "size": 100 } }]).await.map_err(err)?.try_collect().await.map_err(err)?;
    let mut fields: Vec<(String, Vec<&'static str>, usize)> = Vec::new();
    for d in &docs {
        for (k, v) in d {
            let i = match fields.iter().position(|f| &f.0 == k) {
                Some(i) => i,
                None => {
                    fields.push((k.clone(), Vec::new(), 0));
                    fields.len() - 1
                }
            };
            let t = type_name(v);
            if !fields[i].1.contains(&t) {
                fields[i].1.push(t);
            }
            fields[i].2 += 1;
        }
    }
    let n = docs.len();
    let rows = fields
        .into_iter()
        .map(|(name, types, seen)| {
            let key = if name == "_id" { "PRIMARY KEY" } else { "" };
            vec![Some(name), Some(types.join(", ")), Some(format!("{seen} of {n}")), Some(key.into())]
        })
        .collect();
    Ok(Grid { columns: vec!["field".into(), "types".into(), "in documents".into(), "key".into()], rows, affected: 0 })
}

/// Columns: name, columns (the index keys as JSON), unique.
pub async fn indexes(client: &Client, db: &str, coll: &str) -> Result<Grid, String> {
    let c = client.database(db).collection::<Document>(coll);
    let list: Vec<_> = c.list_indexes().await.map_err(err)?.try_collect().await.map_err(err)?;
    let rows = list
        .into_iter()
        .map(|ix| {
            let o = ix.options.unwrap_or_default();
            let unique = o.unique.unwrap_or(false) || o.name.as_deref() == Some("_id_");
            vec![o.name, Some(Bson::Document(ix.keys).into_relaxed_extjson().to_string()), Some(if unique { "YES" } else { "NO" }.into())]
        })
        .collect();
    Ok(Grid { columns: vec!["name".into(), "columns".into(), "unique".into()], rows, affected: 0 })
}

fn number(b: Option<&Bson>) -> Option<f64> {
    match b? {
        Bson::Double(f) => Some(*f),
        Bson::Int32(i) => Some(*i as f64),
        Bson::Int64(i) => Some(*i as f64),
        _ => None,
    }
}

/// Version, size in bytes (data + indexes) and uptime in seconds; None where the user lacks the rights.
pub async fn info(client: &Client, db: &str) -> [Option<String>; 3] {
    let run = |cmd: Document| async move { client.database(db).run_command(cmd).await.ok() };
    let (b, s, u) = futures_util::future::join3(run(doc! { "buildInfo": 1 }), run(doc! { "dbStats": 1 }), run(doc! { "serverStatus": 1 })).await;
    let version = b.and_then(|d| d.get_str("version").ok().map(String::from));
    let size = s.and_then(|d| Some(number(d.get("dataSize"))? + number(d.get("indexSize")).unwrap_or(0.0)));
    let uptime = u.and_then(|d| number(d.get("uptime")));
    [version, size.map(|n| (n as u64).to_string()), uptime.map(|n| (n as u64).to_string())]
}

/// Commands that change data or schema: refused while the connection is read-only.
pub fn is_write(text: &str) -> bool {
    const WRITES: [&str; 12] = ["insert", "update", "delete", "findAndModify", "drop", "dropDatabase", "create", "createIndexes", "dropIndexes", "renameCollection", "collMod", "bulkWrite"];
    let Ok(cmd) = parse_doc(text.trim()) else { return false };
    let first = cmd.keys().next().map(String::as_str).unwrap_or("");
    let pipeline_writes = cmd.get_array("pipeline").is_ok_and(|p| p.iter().any(|s| s.as_document().is_some_and(|d| d.contains_key("$out") || d.contains_key("$merge"))));
    WRITES.contains(&first) || pipeline_writes
}

#[cfg(test)]
mod tests {
    #[test]
    fn write_commands_are_spotted() {
        assert!(super::is_write(r#"{ "insert": "u", "documents": [] }"#));
        assert!(super::is_write(r#"{ "aggregate": "u", "pipeline": [{ "$out": "x" }] }"#));
        assert!(!super::is_write(r#"{ "find": "u" }"#));
    }

    use super::*;
    use mongodb::bson::oid::ObjectId;

    #[test]
    fn documents_become_a_grid() {
        let id = ObjectId::new();
        let docs = vec![
            doc! { "_id": id, "name": "Aarav", "plan": "pro", "tags": ["a", "b"] },
            doc! { "_id": 2_i32, "name": "Priya", "plan": Bson::Null, "visits": 3_i64 },
        ];
        let g = grid(&docs);
        assert_eq!(g.columns, ["_id", "name", "plan", "tags", "visits"]);
        assert_eq!(g.rows[0][0].as_deref(), Some(id.to_hex().as_str()));
        assert_eq!(g.rows[0][3].as_deref(), Some(r#"["a","b"]"#));
        assert_eq!(g.rows[0][4], None); // field missing in this document
        assert_eq!(g.rows[1][2], None); // explicit null
        assert_eq!(g.rows[1][4].as_deref(), Some("3"));
    }

    // Real server: QUERYDB_MONGO=1 cargo test mongo (localhost:27017, no auth, e.g. `docker run -p 27017:27017 mongo`).
    // Works in a throwaway `querydb_test` database and drops it afterwards.
    #[tokio::test]
    async fn against_a_real_server() {
        if std::env::var("QUERYDB_MONGO").is_err() {
            return;
        }
        let c = Conn { id: "t".into(), name: "t".into(), driver: "mongodb".into(), kind: "MongoDB".into(), tags: vec!["LOCAL".into()],
            host: "localhost".into(), port: String::new(), user: String::new(), database: "querydb_test".into(), srv: false, tls: String::new(), ca_cert: String::new(), last_used: None, folder: String::new() };
        let (client, db) = connect(&c, "").await.unwrap();
        client.database(&db).drop().await.unwrap();
        let ins = command(&client, &db, r#"{"insert": "users", "documents": [{"name": "Aarav", "plan": "pro"}, {"name": "Priya", "plan": "free", "visits": 3}]}"#).await.unwrap();
        assert_eq!(ins.affected, 2);
        let o = objects(&client, &db).await.unwrap();
        assert_eq!(o.rows, [[Some("users".into()), Some("collection".into())]]);
        let (g, total) = page(&client, &db, "users", 200, 0).await.unwrap();
        assert_eq!((g.rows.len(), total.as_deref()), (2, Some("2")));
        assert_eq!(g.columns, ["_id", "name", "plan", "visits"]);
        assert_eq!(page(&client, &db, "users", 200, 1).await.unwrap().1, None);
        let s = structure(&client, &db, "users").await.unwrap();
        assert!(s.rows.iter().any(|r| r[0].as_deref() == Some("visits") && r[2].as_deref() == Some("1 of 2")));
        let agg = command(&client, &db, r#"{"aggregate": "users", "pipeline": [{"$group": {"_id": "$plan", "n": {"$sum": 1}}}]}"#).await.unwrap();
        assert_eq!(agg.rows.len(), 2);
        client.database(&db).drop().await.unwrap();
    }

    #[test]
    fn json_input_is_parsed_and_checked() {
        assert_eq!(parse_doc(r#"{"plan": "pro"}"#).unwrap(), doc! { "plan": "pro" });
        let oid = parse_doc(r#"{"_id": {"$oid": "65f1c0b3e2a7d4c4e9d1a2b8"}}"#).unwrap();
        assert!(matches!(oid.get("_id"), Some(Bson::ObjectId(_))));
        assert!(parse_doc("[1, 2]").unwrap_err().contains("JSON object"));
        assert!(parse_doc("{plan: pro}").unwrap_err().starts_with("Not valid JSON"));
    }
}
