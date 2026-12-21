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

pub(crate) fn keychain(id: &str) -> R<keyring::Entry> {
    keyring::Entry::new("QueryDB", id).map_err(|e| e.to_string())
}

pub(crate) async fn password(id: &str) -> R<String> {
    let id = id.to_string();
    tauri::async_runtime::spawn_blocking(move || match keychain(&id)?.get_password() {
        Ok(p) => Ok(p),
        Err(keyring::Error::NoEntry) => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stores a secret under `id`; an empty one removes it.
pub(crate) async fn set_password(id: &str, pw: String) -> R<()> {
    let id = id.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let e = keychain(&id)?;
        if pw.is_empty() {
            match e.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(err) => Err(err.to_string()),
            }
        } else {
            e.set_password(&pw).map_err(|e| e.to_string())
        }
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
