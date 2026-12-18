//! Redis (and Valkey): keys are listed like tables, and a key's contents become its rows, by type.
//! Queries are redis-cli style: one command per line, e.g. `HGETALL user:1`.
use crate::db::{err, port, Grid};
use crate::Conn;
use redis::{aio::MultiplexedConnection, ConnectionAddr, IntoConnectionInfo, RedisConnectionInfo, Value};
use serde_json::{Map, Value as Json};
use std::time::Duration;

/// Keys listed in the sidebar. SCAN is incremental, so a huge keyspace is cut here rather than walked.
const MAX_KEYS: usize = 2000;

#[derive(Clone)]
pub struct Kv {
    conn: MultiplexedConnection,
    db: i64,
    read_only: bool,
}

/// Connects and pings. `database` is the numeric database (default 0); `srv` means TLS (rediss://).
pub async fn connect(c: &Conn, pw: &str, database: &str, read_only: bool) -> Result<Kv, String> {
    let _ = rustls::crypto::ring::default_provider().install_default(); // Err: already installed
    let host = match c.host.trim() {
        "" => "localhost".to_string(),
        h => h.to_string(),
    };
    let port = port(&c.port, 6379);
    let addr = if c.srv { ConnectionAddr::TcpTls { host, port, insecure: false, tls_params: None } } else { ConnectionAddr::Tcp(host, port) };
    let db = database.trim().parse::<i64>().unwrap_or(0);
    let mut settings = RedisConnectionInfo::default().set_db(db);
    if !c.user.is_empty() {
        settings = settings.set_username(&c.user);
    }
    if !pw.is_empty() {
        settings = settings.set_password(pw);
    }
    let client = redis::Client::open(addr.into_connection_info().map_err(err)?.set_redis_settings(settings)).map_err(err)?;
    let conn = tokio::time::timeout(Duration::from_secs(10), client.get_multiplexed_async_connection())
        .await
        .map_err(|_| "Timed out connecting to Redis".to_string())?
        .map_err(err)?;
    let kv = Kv { conn, db, read_only };
    kv.call(&["PING"]).await?;
    Ok(kv)
}

impl Kv {
    async fn call(&self, args: &[&str]) -> Result<Value, String> {
        let mut cmd = redis::cmd(args[0]);
        for a in &args[1..] {
            cmd.arg(*a);
        }
        tokio::time::timeout(Duration::from_secs(60), cmd.query_async::<Value>(&mut self.conn.clone()))
            .await
            .map_err(|_| "The command timed out".to_string())?
            .map_err(err)
    }

    pub fn db(&self) -> i64 {
        self.db
    }

    /// Runs each line as a command; the last reply is shown.
    pub async fn command(&self, text: &str) -> Result<Grid, String> {
        let mut g = Grid::default();
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            let args = split(line)?;
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            if self.read_only {
                self.check(&args).await?;
            }
            g = reply(&self.call(&args).await?);
        }
        Ok(g)
    }

    /// Read-only connections: the server knows which commands write (COMMAND INFO flags), so ask it.
    async fn check(&self, args: &[&str]) -> Result<(), String> {
        let name = args[0].to_lowercase();
        let mut tries = vec![name.clone()];
        if let Some(sub) = args.get(1) {
            tries.insert(0, format!("{name}|{}", sub.to_lowercase())); // CONFIG|SET before CONFIG
        }
        let mut flags = Vec::new();
        for t in &tries {
            if let Ok(Value::Array(a)) = self.call(&["COMMAND", "INFO", t]).await {
                if let Some(Value::Array(info)) = a.first() {
                    flags = items(info.get(2).unwrap_or(&Value::Nil)).iter().filter_map(|f| text(f)).map(|f| f.to_lowercase()).collect();
                    break;
                }
            }
        }
        // scripts and transactions can hide a write from COMMAND INFO
        let hides = ["eval", "evalsha", "fcall", "exec", "script", "function"].contains(&name.as_str());
        if hides || flags.iter().any(|f| f == "write" || f == "admin") {
            return Err("This connection is read-only. Unlock it in the header to change data.".into());
        }
        Ok(())
    }

    /// Columns: name, kind (the key's type; "key" for types without their own group). The first MAX_KEYS keys.
    pub async fn objects(&self) -> Result<Grid, String> {
        let mut keys: Vec<String> = Vec::new();
        let mut cursor = "0".to_string();
        loop {
            let v = self.call(&["SCAN", &cursor, "COUNT", "500"]).await?;
            let parts = items(&v);
            cursor = parts.first().and_then(|c| text(c)).unwrap_or_else(|| "0".into());
            keys.extend(items(parts.get(1).unwrap_or(&&Value::Nil)).iter().filter_map(|k| text(k)));
            if cursor == "0" || keys.len() >= MAX_KEYS {
                break;
            }
        }
        keys.sort();
        keys.dedup();
        keys.truncate(MAX_KEYS);
        let mut pipe = redis::pipe();
        for k in &keys {
            pipe.cmd("TYPE").arg(k);
        }
        let types: Vec<String> = pipe.query_async(&mut self.conn.clone()).await.map_err(err)?;
        let rows = keys.into_iter().zip(types).map(|(k, t)| vec![Some(k), Some(if KINDS.contains(&t.as_str()) { t } else { "key".into() })]).collect();
        Ok(Grid { columns: vec!["name".into(), "kind".into()], rows, affected: 0 })
    }

    async fn kind(&self, key: &str) -> Result<String, String> {
        Ok(text(&self.call(&["TYPE", key]).await?).unwrap_or_default())
    }

    async fn len(&self, key: &str, kind: &str) -> Option<String> {
        let cmd = match kind {
            "string" => "STRLEN",
            "hash" => "HLEN",
            "list" => "LLEN",
            "set" => "SCARD",
            "zset" => "ZCARD",
            "stream" => "XLEN",
            _ => return None,
        };
        text(&self.call(&[cmd, key]).await.ok()?)
    }

    /// A page of the key's contents, plus its length on the first page (see Db::page).
    // ponytail: hashes and sets are read whole and sliced; a huge one is slow. HSCAN/SSCAN has no stable offset.
    pub async fn page(&self, key: &str, limit: u32, offset: u32) -> Result<(Grid, Option<String>), String> {
        let (lo, hi) = (offset as usize, offset as usize + limit as usize);
        let range = [lo.to_string(), (hi - 1).to_string()];
        let kind = self.kind(key).await?;
        let grid = match kind.as_str() {
            "string" => table(&["value"], vec![vec![text(&self.call(&["GET", key]).await?)]]),
            "hash" => {
                let all = strings(&self.call(&["HGETALL", key]).await?);
                table(&["field", "value"], all.chunks(2).skip(lo).take(limit as usize).map(|p| p.to_vec()).collect())
            }
            "list" => {
                let rows = strings(&self.call(&["LRANGE", key, &range[0], &range[1]]).await?);
                table(&["index", "value"], rows.into_iter().enumerate().map(|(i, v)| vec![Some((lo + i).to_string()), v]).collect())
            }
            "set" => {
                let mut all = strings(&self.call(&["SMEMBERS", key]).await?);
                all.sort();
                table(&["member"], all.into_iter().skip(lo).take(limit as usize).map(|m| vec![m]).collect())
            }
            "zset" => {
                let all = strings(&self.call(&["ZRANGE", key, &range[0], &range[1], "WITHSCORES"]).await?);
                table(&["member", "score"], all.chunks(2).map(|p| p.to_vec()).collect())
            }
            "stream" => {
                let v = self.call(&["XRANGE", key, "-", "+", "COUNT", &hi.to_string()]).await?;
                let rows = items(&v)
                    .into_iter()
                    .skip(lo)
                    .map(|e| {
                        let e = items(e);
                        let fields = strings(e.get(1).unwrap_or(&&Value::Nil));
                        let obj: Map<String, Json> = fields.chunks(2).map(|p| (p[0].clone().unwrap_or_default(), p.get(1).cloned().flatten().map_or(Json::Null, Json::String))).collect();
                        vec![e.first().and_then(|id| text(id)), Some(Json::Object(obj).to_string())]
                    })
                    .collect();
                table(&["id", "fields"], rows)
            }
            "none" => return Err(format!("{key} doesn't exist (it may have expired).")),
            other => return Err(format!("QueryDB can't show a {other} key. Use a command in a query tab.")),
        };
        let total = if offset == 0 { self.len(key, &kind).await } else { None };
        Ok((grid, total))
    }

    /// Columns: property, value. Type, length, expiry, encoding, memory.
    pub async fn structure(&self, key: &str) -> Result<Grid, String> {
        let kind = self.kind(key).await?;
        let ttl = self.call(&["TTL", key]).await.ok().and_then(|v| text(&v)).map(|t| match t.as_str() {
            "-1" => "no expiry".to_string(),
            "-2" => "missing".to_string(),
            s => format!("{s} s"),
        });
        let enc = self.call(&["OBJECT", "ENCODING", key]).await.ok().and_then(|v| text(&v));
        let mem = self.call(&["MEMORY", "USAGE", key]).await.ok().and_then(|v| text(&v)).map(|b| format!("{b} bytes"));
        let len = self.len(key, &kind).await;
        let rows = [("type", Some(kind)), ("length", len), ("expires in", ttl), ("encoding", enc), ("memory", mem)].into_iter().map(|(k, v)| vec![Some(k.into()), v]).collect();
        Ok(Grid { columns: vec!["property".into(), "value".into()], rows, affected: 0 })
    }

    /// How many numbered databases the server has (16 unless CONFIG says otherwise or is refused).
    pub async fn database_count(&self) -> usize {
        let v = self.call(&["CONFIG", "GET", "databases"]).await.ok();
        v.and_then(|v| strings(&v).get(1).cloned().flatten()).and_then(|n| n.parse().ok()).unwrap_or(16)
    }

    /// Version, memory in bytes and uptime in seconds, from INFO.
    pub async fn info(&self) -> [Option<String>; 3] {
        let Ok(v) = self.call(&["INFO"]).await else { return [None, None, None] };
        let t = text(&v).unwrap_or_default();
        let get = |k: &str| t.lines().find_map(|l| l.strip_prefix(k).and_then(|r| r.strip_prefix(':')).map(|r| r.trim().to_string()));
        [get("valkey_version").or_else(|| get("redis_version")), get("used_memory"), get("uptime_in_seconds")]
    }
}

const KINDS: [&str; 6] = ["string", "hash", "list", "set", "zset", "stream"];

fn table(columns: &[&str], rows: Vec<Vec<Option<String>>>) -> Grid {
    Grid { columns: columns.iter().map(|c| c.to_string()).collect(), rows, affected: 0 }
}

/// The elements of an array-like reply.
fn items(v: &Value) -> Vec<&Value> {
    match v {
        Value::Array(a) | Value::Set(a) => a.iter().collect(),
        _ => vec![],
    }
}

fn strings(v: &Value) -> Vec<Option<String>> {
    items(v).into_iter().map(text).collect()
}

fn text(v: &Value) -> Option<String> {
    Some(match v {
        Value::Nil => return None,
        Value::Int(i) => i.to_string(),
        Value::BulkString(b) => String::from_utf8_lossy(b).into_owned(),
        Value::SimpleString(s) => s.clone(),
        Value::Okay => "OK".into(),
        Value::Double(d) => d.to_string(),
        Value::Boolean(b) => b.to_string(),
        Value::VerbatimString { text, .. } => text.clone(),
        Value::Array(_) | Value::Set(_) | Value::Map(_) => json(v).to_string(),
        other => format!("{other:?}"),
    })
}

fn json(v: &Value) -> Json {
    match v {
        Value::Array(a) | Value::Set(a) => Json::Array(a.iter().map(json).collect()),
        Value::Map(m) => Json::Object(m.iter().map(|(k, v)| (text(k).unwrap_or_default(), json(v))).collect()),
        Value::Int(i) => Json::from(*i),
        other => text(other).map_or(Json::Null, Json::String),
    }
}

/// A command's reply: a list becomes one row per element, anything else one cell.
fn reply(v: &Value) -> Grid {
    let rows = match v {
        Value::Array(_) | Value::Set(_) => items(v).into_iter().map(|e| vec![text(e)]).collect(),
        Value::Nil => vec![],
        other => vec![vec![text(other)]],
    };
    table(&["value"], rows)
}

/// redis-cli style words: whitespace separated, "double" or 'single' quotes keep spaces, \" and \\ inside double quotes.
fn split(line: &str) -> Result<Vec<String>, String> {
    let (mut out, mut cur, mut quote, mut has) = (Vec::new(), String::new(), None::<char>, false);
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some('"'), '\\') => match chars.next() {
                Some('n') => cur.push('\n'),
                Some('t') => cur.push('\t'),
                Some(x) => cur.push(x),
                None => return Err("Unclosed quote".into()),
            },
            (Some(_), c) => cur.push(c),
            (None, '"' | '\'') => (quote, has) = (Some(c), true),
            (None, c) if c.is_whitespace() => {
                if has || !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                    has = false;
                }
            }
            (None, c) => cur.push(c),
        }
    }
    if quote.is_some() {
        return Err("Unclosed quote".into());
    }
    if has || !cur.is_empty() {
        out.push(cur);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_are_split_like_redis_cli() {
        assert_eq!(split(r#"SET "a b" 'c d' e"#).unwrap(), ["SET", "a b", "c d", "e"]);
        assert_eq!(split(r#"SET k "x \"y\"" """#).unwrap(), ["SET", "k", r#"x "y""#, ""]);
        assert!(split("GET \"oops").is_err());
    }

    #[test]
    fn replies_become_grids() {
        let g = reply(&Value::Array(vec![Value::BulkString(b"a".to_vec()), Value::Nil, Value::Int(3)]));
        assert_eq!(g.rows, [[Some("a".into())], [None], [Some("3".into())]]);
        assert_eq!(reply(&Value::Okay).rows, [[Some("OK".into())]]);
        assert!(reply(&Value::Nil).rows.is_empty());
        let nested = Value::Array(vec![Value::Array(vec![Value::Int(1), Value::BulkString(b"x".to_vec())])]);
        assert_eq!(reply(&nested).rows, [[Some(r#"[1,"x"]"#.into())]]);
    }
}
