//! OpenSearch over its REST API. Indexes are listed like tables and documents become rows
//! (`_id`, then the `_source` fields as columns). Queries are Dev Tools style: a request line
//! (`GET my-index/_search`) and an optional JSON body.
use crate::db::{err, port, Grid};
use crate::Conn;
use reqwest::Method;
use serde_json::{json, Map, Value};
use std::time::Duration;

#[derive(Clone)]
pub struct Search {
    http: reqwest::Client,
    base: String,
    auth: Option<(String, String)>,
    bearer: Option<String>, // Turso's token
    read_only: bool,
}

/// Connects (GET /) and returns the client plus the cluster version.
/// `srv` means https. Certificates are verified against the system CAs unless `tls` says "custom" (trust `ca_cert`) or "insecure".
/// `default_port` and `ping` (a GET path, if the service has one) let httpsql.rs share this client.
pub async fn connect(c: &Conn, pw: &str, read_only: bool, default_port: u16, ping: Option<&str>) -> Result<Search, String> {
    let _ = rustls::crypto::ring::default_provider().install_default(); // Err: already installed
    let host = match c.host.trim() {
        "" => "localhost",
        h => h,
    };
    // hosted services: always https, and the password is an API token
    let token = matches!(c.driver.as_str(), "turso" | "d1" | "databricks" | "snowflake");
    let mut b = reqwest::Client::builder().user_agent("QueryDB").connect_timeout(Duration::from_secs(10)).timeout(Duration::from_secs(60));
    if c.srv && !token {
        match c.tls.as_str() {
            "insecure" => b = b.danger_accept_invalid_certs(true),
            "custom" => {
                let pem = std::fs::read(c.ca_cert.trim()).map_err(|e| format!("Can't read the CA certificate {}: {e}", c.ca_cert.trim()))?;
                b = b.add_root_certificate(reqwest::Certificate::from_pem(&pem).map_err(|e| format!("Not a PEM certificate: {e}"))?);
            }
            _ => {}
        }
    }
    let s = Search {
        http: b.build().map_err(err)?,
        base: if c.driver == "d1" { "https://api.cloudflare.com".into() } else { format!("{}://{host}:{}", if c.srv || token { "https" } else { "http" }, port(&c.port, default_port)) },
        // Trino names the user in a header; over plain http it refuses a password, so send one only when there is one
        auth: (!token && !c.user.is_empty() && (c.driver != "trino" || !pw.is_empty())).then(|| (c.user.clone(), pw.to_string())),
        bearer: token.then(|| pw.to_string()),
        read_only,
    };
    if let Some(p) = ping {
        s.send(Method::GET, p, "").await?;
    }
    Ok(s)
}

impl Search {
    pub(super) async fn send(&self, method: Method, path: &str, body: &str) -> Result<Value, String> {
        self.send_with(method, path, body, &[]).await
    }

    pub(super) async fn send_with(&self, method: Method, path: &str, body: &str, headers: &[(&str, &str)]) -> Result<Value, String> {
        let mut req = self.http.request(method, format!("{}/{}", self.base, path.trim_start_matches('/')));
        if let Some((u, p)) = &self.auth {
            req = req.basic_auth(u, Some(p));
        }
        if let Some(t) = &self.bearer {
            req = req.bearer_auth(t);
        }
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        if !body.is_empty() {
            req = req.header("content-type", "application/json").body(body.to_string());
        }
        let res = req.send().await.map_err(|e| self.failed(&e))?;
        let (ok, text) = (res.status().is_success(), res.text().await.map_err(err)?);
        let v: Value = serde_json::from_str(&text).unwrap_or_else(|_| Value::String(text.clone()));
        if ok {
            return Ok(v);
        }
        let reason = v["error"]["reason"].as_str().or(v["error"].as_str()).or(v["errorMessage"].as_str()).or(v["errors"][0]["message"].as_str()).or(v["message"].as_str());
        Err(reason.map(String::from).unwrap_or(text))
    }

    /// reqwest's own text hides the cause ("error sending request"), so spell out the chain and point at TLS when that is the reason.
    fn failed(&self, e: &reqwest::Error) -> String {
        let mut text = e.to_string();
        let mut src = std::error::Error::source(e);
        while let Some(s) = src {
            text.push_str(&format!(": {s}"));
            src = s.source();
        }
        let lower = text.to_lowercase();
        if self.base.starts_with("https") && (lower.contains("certificate") || lower.contains("handshake") || lower.contains("tls") || lower.contains("unknownissuer")) {
            format!("The TLS certificate of {} was rejected ({text}). For a self-signed server set TLS to Custom CA or Insecure.", self.base)
        } else if e.is_connect() {
            format!("Nothing answered at {}: {text}", self.base)
        } else {
            err(e)
        }
    }

    pub(super) fn read_only(&self) -> bool {
        self.read_only
    }

    pub async fn command(&self, text: &str) -> Result<Grid, String> {
        let (method, path, body) = parse_request(text)?;
        if self.read_only && is_write(&method, &path) {
            return Err("This connection is read-only. Unlock it in the header to change data.".into());
        }
        Ok(grid(&self.send(method, &path, &body).await?))
    }

    /// Columns: name, kind ("index"). System indexes (dot-prefixed) are left out.
    pub async fn objects(&self) -> Result<Grid, String> {
        let v = self.send(Method::GET, "_cat/indices?format=json&h=index", "").await?;
        let mut rows: Vec<Vec<Option<String>>> =
            v.as_array().into_iter().flatten().filter_map(|i| i["index"].as_str()).filter(|n| !n.starts_with('.')).map(|n| vec![Some(n.into()), Some("index".into())]).collect();
        rows.sort();
        Ok(Grid { columns: vec!["name".into(), "kind".into()], rows, affected: 0 })
    }

    /// A page of documents, plus the total on the first page (see Db::page).
    pub async fn page(&self, index: &str, limit: u32, offset: u32) -> Result<(Grid, Option<String>), String> {
        let body = json!({ "from": offset, "size": limit, "track_total_hits": offset == 0 }).to_string();
        let v = self.send(Method::POST, &format!("{}/_search", enc(index)), &body).await?;
        let total = (offset == 0).then(|| v["hits"]["total"]["value"].as_u64().map(|n| n.to_string())).flatten();
        Ok((grid(&v), total))
    }

    /// Columns: field, type. Nested objects are flattened to `a.b`.
    pub async fn structure(&self, index: &str) -> Result<Grid, String> {
        let v = self.send(Method::GET, &format!("{}/_mapping", enc(index)), "").await?;
        let mut rows = Vec::new();
        for m in v.as_object().into_iter().flat_map(|o| o.values()) {
            fields(&m["mappings"]["properties"], "", &mut rows);
        }
        rows.sort();
        rows.dedup();
        Ok(Grid { columns: vec!["field".into(), "type".into()], rows, affected: 0 })
    }

    /// Version, size in bytes and uptime in seconds; None where the user lacks the rights.
    pub async fn info(&self) -> [Option<String>; 3] {
        let version = self.send(Method::GET, "", "").await.ok().and_then(|v| v["version"]["number"].as_str().map(String::from));
        let stats = self.send(Method::GET, "_cluster/stats", "").await.ok();
        let size = stats.as_ref().and_then(|v| v["indices"]["store"]["size_in_bytes"].as_u64());
        let up = stats.as_ref().and_then(|v| v["nodes"]["jvm"]["max_uptime_in_millis"].as_u64());
        [version, size.map(|n| n.to_string()), up.map(|n| (n / 1000).to_string())]
    }
}

/// Index names go in the URL path.
pub(super) fn enc(name: &str) -> String {
    name.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn fields(props: &Value, prefix: &str, out: &mut Vec<Vec<Option<String>>>) {
    for (k, f) in props.as_object().into_iter().flatten() {
        let name = format!("{prefix}{k}");
        if f["properties"].is_object() {
            fields(&f["properties"], &format!("{name}."), out);
        } else {
            out.push(vec![Some(name), Some(f["type"].as_str().unwrap_or("object").into())]);
        }
    }
}

/// "GET my-index/_search" on the first line, the JSON body (if any) after it.
fn parse_request(text: &str) -> Result<(Method, String, String), String> {
    let text = text.trim();
    let (line, body) = text.split_once('\n').unwrap_or((text, ""));
    let mut w = line.split_whitespace();
    let method = w.next().and_then(|m| m.to_uppercase().parse::<Method>().ok()).filter(|m| ["GET", "POST", "PUT", "DELETE", "HEAD"].contains(&m.as_str()));
    match (method, w.next(), w.next()) {
        (Some(m), Some(path), None) => Ok((m, path.into(), body.trim().into())),
        _ => Err("Start with a request line, like GET my-index/_search, then an optional JSON body.".into()),
    }
}

/// Anything but a read: not GET/HEAD, and not one of the POST endpoints that only search.
fn is_write(method: &Method, path: &str) -> bool {
    const READS: [&str; 9] = ["_search", "_count", "_msearch", "_mget", "_explain", "_validate/query", "_analyze", "_sql", "_ppl"];
    let path = path.split('?').next().unwrap_or("").trim_end_matches('/');
    !matches!(method.as_str(), "GET" | "HEAD") && !READS.iter().any(|r| path.ends_with(r))
}

pub(super) fn cell(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

/// Any response → grid: search hits, SQL plugin rows, an array of objects (_cat), or the object itself as one row.
pub(super) fn grid(v: &Value) -> Grid {
    if let (Some(schema), Some(rows)) = (v["schema"].as_array(), v["datarows"].as_array()) {
        let columns = schema.iter().map(|c| c["alias"].as_str().or(c["name"].as_str()).unwrap_or("").to_string()).collect();
        let rows = rows.iter().map(|r| r.as_array().into_iter().flatten().map(cell).collect()).collect();
        return Grid { columns, rows, affected: 0 };
    }
    let hits = v["hits"]["hits"].as_array().filter(|h| !h.is_empty() || v.get("aggregations").is_none());
    let docs: Vec<Map<String, Value>> = match (hits, v) {
        (Some(hits), _) => hits
            .iter()
            .map(|h| {
                let mut d = Map::new();
                d.insert("_id".into(), h["_id"].clone());
                d.extend(h["_source"].as_object().cloned().unwrap_or_default());
                d
            })
            .collect(),
        (None, Value::Array(a)) => a.iter().filter_map(|x| x.as_object().cloned()).collect(),
        (None, Value::Object(o)) => vec![o.clone()],
        (None, other) => vec![Map::from_iter([("result".to_string(), other.clone())])],
    };
    let mut columns: Vec<String> = Vec::new();
    for k in docs.iter().flat_map(|d| d.keys()) {
        if !columns.contains(k) {
            columns.push(k.clone());
        }
    }
    let rows = docs.iter().map(|d| columns.iter().map(|c| d.get(c).and_then(cell)).collect()).collect();
    Grid { columns, rows, affected: 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_are_parsed_and_writes_spotted() {
        let (m, p, b) = parse_request("get logs/_search\n{ \"size\": 1 }").unwrap();
        assert_eq!((m.as_str(), p.as_str(), b.as_str()), ("GET", "logs/_search", "{ \"size\": 1 }"));
        assert!(parse_request("{ \"size\": 1 }").is_err());
        assert!(parse_request("GET").is_err());
        assert!(!is_write(&Method::POST, "logs/_search?size=1"));
        assert!(!is_write(&Method::POST, "_plugins/_sql"));
        assert!(!is_write(&Method::GET, "_cat/indices"));
        assert!(is_write(&Method::POST, "logs/_doc"));
        assert!(is_write(&Method::DELETE, "logs"));
        assert!(is_write(&Method::POST, "logs/_delete_by_query"));
    }

    #[test]
    fn responses_become_grids() {
        let hits = json!({ "hits": { "total": { "value": 2 }, "hits": [
            { "_id": "a", "_source": { "n": 1, "tags": ["x"] } }, { "_id": "b", "_source": { "n": null, "extra": "y" } }] } });
        let g = grid(&hits);
        assert_eq!(g.columns, ["_id", "n", "tags", "extra"]);
        assert_eq!(g.rows[0], [Some("a".into()), Some("1".into()), Some(r#"["x"]"#.into()), None]);
        assert_eq!(g.rows[1][1], None);
        let sql = grid(&json!({ "schema": [{ "name": "n", "alias": "count" }], "datarows": [[3]] }));
        assert_eq!((sql.columns, sql.rows), (vec!["count".to_string()], vec![vec![Some("3".to_string())]]));
        let aggs = grid(&json!({ "hits": { "hits": [] }, "aggregations": { "by": { "buckets": [] } } }));
        assert_eq!(aggs.columns, ["hits", "aggregations"]);
        assert_eq!(grid(&json!([{ "index": "a" }, { "index": "b" }])).rows.len(), 2);
        assert_eq!(enc("a b/c"), "a%20b%2Fc");
    }
}
