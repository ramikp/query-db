//! Saved connections: the JSON file in the app config dir, and passwords in the OS password store.
use crate::R;
use serde::{Deserialize, Deserializer, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// A saved connection. The password never lives here: it is kept in the OS password store (keyring crate) under the id.
#[derive(Serialize, Deserialize, Clone)]
pub struct Conn {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub driver: String, // postgres | mysql | sqlite | mongodb | neo4j | opensearch
    #[serde(default)]
    pub kind: String, // what the user picked (e.g. Supabase), for display
    /// Labels like LOCAL / PROD or the user's own. Older files stored one as `"env": "LOCAL"`: read that too.
    #[serde(default, alias = "env", deserialize_with = "one_or_many")]
    pub tags: Vec<String>,
    #[serde(default)]
    pub folder: String, // optional group on the start screen
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: String,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub database: String, // file path for sqlite
    #[serde(default)]
    pub srv: bool, // MongoDB: mongodb+srv:// (DNS seed list, e.g. Atlas). Neo4j: neo4j+s:// (TLS). OpenSearch: https
    #[serde(default)]
    pub tls: String, // HTTP drivers over https: "" = system CA, "custom" = trust `ca_cert`, "insecure" = accept any certificate
    #[serde(default)]
    pub ca_cert: String, // path to a PEM file, for tls = "custom"
    #[serde(default)]
    pub last_used: Option<u64>, // unix seconds of the last successful open, for "Recent"
}

fn one_or_many<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum T {
        One(String),
        Many(Vec<String>),
    }
    Ok(match T::deserialize(d)? {
        T::One(s) if s.is_empty() => vec![],
        T::One(s) => vec![s],
        T::Many(v) => v,
    })
}

pub(crate) fn store(app: &AppHandle) -> R<PathBuf> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("connections.json"))
}

pub(crate) fn load(app: &AppHandle) -> R<Vec<Conn>> {
    match std::fs::read(store(app)?) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

pub(crate) fn save(app: &AppHandle, all: &[Conn]) -> R<()> {
    let path = store(app)?;
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp"); // write-then-rename so a crash can't truncate the list
    std::fs::write(&tmp, serde_json::to_vec_pretty(all).unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(tmp, path).map_err(|e| e.to_string())
}

fn keychain(id: &str) -> R<keyring::Entry> {
    keyring::Entry::new("QueryDB", id).map_err(|e| e.to_string())
}

// Every secret lives in ONE keychain item (a JSON map), read once per run: macOS asks permission per item, so one item
// means one prompt instead of one per connection, AI key and the store key.
type Vault = std::collections::BTreeMap<String, String>;
static VAULT: std::sync::Mutex<Option<Vault>> = std::sync::Mutex::new(None);
const VAULT_ITEM: &str = "vault";

fn locked<T>(f: impl FnOnce(&mut Vault) -> R<T>) -> R<T> {
    let mut g = VAULT.lock().unwrap_or_else(|e| e.into_inner());
    if g.is_none() {
        *g = Some(match keychain(VAULT_ITEM)?.get_password() {
            Ok(j) => serde_json::from_str(&j).map_err(|_| "the saved passwords are damaged".to_string())?,
            Err(keyring::Error::NoEntry) => Vault::new(),
            Err(e) => return Err(e.to_string()),
        });
    }
    f(g.as_mut().unwrap())
}

fn flush(v: &Vault) -> R<()> {
    keychain(VAULT_ITEM)?.set_password(&serde_json::to_string(v).unwrap()).map_err(|e| e.to_string())
}

/// The secret for `id`, or "". One saved by an older version in its own keychain item is moved into the vault.
pub(crate) async fn password(id: &str) -> R<String> {
    let id = id.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        locked(|v| {
            if let Some(p) = v.get(&id) {
                return Ok(p.clone());
            }
            match keychain(&id)?.get_password() {
                Ok(p) => {
                    v.insert(id.clone(), p.clone());
                    if let Err(e) = flush(v) {
                        v.remove(&id);
                        return Err(e);
                    }
                    let _ = keychain(&id)?.delete_credential();
                    Ok(p)
                }
                Err(keyring::Error::NoEntry) => Ok(String::new()),
                Err(e) => Err(e.to_string()),
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stores a secret under `id`; an empty one removes it.
pub(crate) async fn set_password(id: &str, pw: String) -> R<()> {
    let id = id.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        locked(|v| {
            let before = v.clone();
            if pw.is_empty() { v.remove(&id); } else { v.insert(id.clone(), pw); }
            if let Err(e) = flush(v) {
                *v = before;
                return Err(e);
            }
            if let Ok(old) = keychain(&id) {
                let _ = old.delete_credential(); // a leftover per-item copy from an older version
            }
            Ok(())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn find(app: &AppHandle, id: &str) -> R<Conn> {
    load(app)?.into_iter().find(|c| c.id == id).ok_or("Connection not found".into())
}

#[cfg(test)]
mod tests {
    use super::Conn;

    #[test]
    fn reads_old_env_and_new_tags() {
        let old: Conn = serde_json::from_str(r#"{"name":"a","driver":"sqlite","env":"PROD"}"#).unwrap();
        assert_eq!(old.tags, ["PROD"]);
        let new: Conn = serde_json::from_str(r#"{"name":"a","driver":"sqlite","tags":["DEV","BILLING"]}"#).unwrap();
        assert_eq!(new.tags, ["DEV", "BILLING"]);
        let none: Conn = serde_json::from_str(r#"{"name":"a","driver":"sqlite"}"#).unwrap();
        assert!(none.tags.is_empty());
        assert!(serde_json::to_string(&new).unwrap().contains(r#""tags":["DEV","BILLING"]"#));
    }
}
