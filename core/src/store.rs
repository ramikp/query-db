//! Query history, saved queries, open query tabs and AI conversations: one SQLite file in the app config dir, every value encrypted
//! with AES-256-GCM under a key kept in the OS password store. The UI reads it all once (ui/lib/store.ts).
// A table per kind, a row per entry, in list order. The UI still names a list by one string, such as
// "querydb.history.<connection id>", and reads or writes it as a JSON array (see `target`).
// ponytail: saving rewrites that connection's rows. Single-row updates when lists get large enough to notice.
use crate::conn::{password, set_password};
use crate::R;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqlitePool, SqlitePoolOptions};
use std::collections::HashMap;
use std::path::Path;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tokio::sync::OnceCell;

/// The password-store entry holding the key, beside the connection ids.
const KEY_ID: &str = "store-key";

/// Each table and the start of the UI's name for its lists.
const TABLES: [(&str, &str); 4] = [
    ("query_history", "querydb.history."),
    ("saved_queries", "querydb.saved."),
    ("ai_chats", "querydb.ai.chats."),
    ("query_tabs", "querydb.tabs."),
];

/// The table and connection a list name stands for. The connection is empty for a bare prefix.
fn target(name: &str) -> R<(&'static str, &str)> {
    TABLES.iter().find_map(|(table, prefix)| Some((*table, name.strip_prefix(prefix)?))).ok_or_else(|| err("unknown list"))
}

#[derive(Default)]
pub(crate) struct Store {
    db: OnceCell<SqlitePool>,
    key: OnceCell<LessSafeKey>,
}

fn err(e: impl std::fmt::Display) -> String {
    format!("Saved history: {e}")
}

async fn open(path: &Path) -> R<SqlitePool> {
    std::fs::create_dir_all(path.parent().ok_or("No app folder")?).map_err(err)?;
    let options = SqliteConnectOptions::new().filename(path).create_if_missing(true).pragma("secure_delete", "on");
    let pool = SqlitePoolOptions::new().max_connections(1).connect_with(options).await.map_err(err)?;
    for (table, _) in TABLES {
        let sql = format!("CREATE TABLE IF NOT EXISTS {table} (connection TEXT NOT NULL, position INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (connection, position))");
        sqlx::query(&sql).execute(&pool).await.map_err(err)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).map_err(err)?;
    }
    Ok(pool)
}

fn cipher(bytes: &[u8]) -> R<LessSafeKey> {
    UnboundKey::new(&AES_256_GCM, bytes).map(LessSafeKey::new).map_err(|_| err("the encryption key is damaged"))
}

/// The key from the password store, made on first use. A missing key is never replaced while there is data it
/// encrypted: that data would be lost for good.
async fn load_key(db: &SqlitePool) -> R<LessSafeKey> {
    let hex = password(KEY_ID).await?;
    if !hex.is_empty() {
        let bytes: Option<Vec<u8>> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok()).collect();
        return cipher(&bytes.ok_or_else(|| err("the encryption key is damaged"))?);
    }
    let mut rows: i64 = if has_old(db).await? { sqlx::query_scalar("SELECT COUNT(*) FROM kv").fetch_one(db).await.map_err(err)? } else { 0 };
    for (table, _) in TABLES {
        rows += sqlx::query_scalar::<_, i64>(&format!("SELECT COUNT(*) FROM {table}")).fetch_one(db).await.map_err(err)?;
    }
    if rows > 0 {
        return Err(err("locked, because its key is no longer in the password store"));
    }
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes).map_err(|_| err("no random numbers"))?;
    set_password(KEY_ID, bytes.iter().map(|b| format!("{b:02x}")).collect()).await?;
    cipher(&bytes)
}

/// nonce ‖ ciphertext ‖ tag. The row's name is authenticated too, so values can't be swapped between rows.
fn seal(key: &LessSafeKey, name: &str, text: &str) -> R<Vec<u8>> {
    let mut nonce = [0u8; NONCE_LEN];
    SystemRandom::new().fill(&mut nonce).map_err(|_| err("no random numbers"))?;
    let mut data = text.as_bytes().to_vec();
    key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(name.as_bytes()), &mut data)
        .map_err(|_| err("couldn't encrypt"))?;
    Ok([nonce.as_slice(), &data].concat())
}

fn unseal(key: &LessSafeKey, name: &str, sealed: &[u8]) -> R<String> {
    let bad = || err("couldn't be decrypted: the key doesn't match or the file is damaged");
    let (nonce, data) = sealed.split_at_checked(NONCE_LEN).ok_or_else(bad)?;
    let mut data = data.to_vec();
    let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| bad())?;
    let text = key.open_in_place(nonce, Aad::from(name.as_bytes()), &mut data).map_err(|_| bad())?;
    String::from_utf8(text.to_vec()).map_err(|_| bad())
}

async fn read_all(db: &SqlitePool, key: &LessSafeKey) -> R<HashMap<String, String>> {
    let mut lists: HashMap<String, Vec<String>> = HashMap::new();
    for (table, prefix) in TABLES {
        let sql = format!("SELECT connection, position, data FROM {table} ORDER BY connection, position");
        let rows: Vec<(String, i64, Vec<u8>)> = sqlx::query_as(&sql).fetch_all(db).await.map_err(err)?;
        for (connection, position, data) in rows {
            let entry = unseal(key, &format!("{table}/{connection}/{position}"), &data)?;
            lists.entry(format!("{prefix}{connection}")).or_default().push(entry);
        }
    }
    Ok(lists.into_iter().map(|(name, entries)| (name, format!("[{}]", entries.join(",")))).collect())
}

/// Replaces one list's rows with `value`, a JSON array.
async fn write(tx: &mut SqliteConnection, key: &LessSafeKey, name: &str, value: &str) -> R<()> {
    let (table, connection) = target(name)?;
    let entries: Vec<Value> = serde_json::from_str(value).map_err(err)?;
    sqlx::query(&format!("DELETE FROM {table} WHERE connection = ?")).bind(connection).execute(&mut *tx).await.map_err(err)?;
    for (position, entry) in entries.iter().enumerate() {
        sqlx::query(&format!("INSERT INTO {table} (connection, position, data) VALUES (?, ?, ?)"))
            .bind(connection)
            .bind(position as i64)
            // the row's place is authenticated too, so entries can't be moved between rows
            .bind(seal(key, &format!("{table}/{connection}/{position}"), &entry.to_string())?)
            .execute(&mut *tx)
            .await
            .map_err(err)?;
    }
    Ok(())
}

async fn save(db: &SqlitePool, key: &LessSafeKey, name: &str, value: &str) -> R<()> {
    let mut tx = db.begin().await.map_err(err)?;
    write(&mut tx, key, name, value).await?;
    tx.commit().await.map_err(err)
}

async fn has_old(db: &SqlitePool) -> R<bool> {
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'kv'").fetch_one(db).await.map_err(err)?;
    Ok(n > 0)
}

/// An earlier build kept every list in one table, `kv`. Moves it into the tables, all or nothing.
async fn split_old(db: &SqlitePool, key: &LessSafeKey) -> R<()> {
    if !has_old(db).await? {
        return Ok(());
    }
    let mut tx = db.begin().await.map_err(err)?;
    let rows: Vec<(String, Vec<u8>)> = sqlx::query_as("SELECT key, value FROM kv").fetch_all(&mut *tx).await.map_err(err)?;
    for (name, value) in rows {
        write(&mut tx, key, &name, &unseal(key, &name, &value)?).await?;
    }
    sqlx::query("DROP TABLE kv").execute(&mut *tx).await.map_err(err)?;
    tx.commit().await.map_err(err)
}

async fn remove(db: &SqlitePool, name: &str, prefix: bool) -> R<()> {
    let (table, connection) = target(name)?;
    if prefix && connection.is_empty() {
        sqlx::query(&format!("DELETE FROM {table}")).execute(db).await.map_err(err)?;
    } else {
        sqlx::query(&format!("DELETE FROM {table} WHERE connection = ?")).bind(connection).execute(db).await.map_err(err)?;
    }
    if has_old(db).await? {
        let sql = if prefix { "DELETE FROM kv WHERE substr(key, 1, length(?1)) = ?1" } else { "DELETE FROM kv WHERE key = ?1" };
        sqlx::query(sql).bind(name).execute(db).await.map_err(err)?;
    }
    Ok(())
}

impl Store {
    async fn db(&self, app: &AppHandle) -> R<&SqlitePool> {
        let path = app.path().app_config_dir().map_err(err)?.join("querydb.db");
        self.db.get_or_try_init(|| open(&path)).await
    }

    async fn unlocked(&self, app: &AppHandle) -> R<(&SqlitePool, &LessSafeKey)> {
        let db = self.db(app).await?;
        let key = self.key.get_or_try_init(|| async {
            let key = load_key(db).await?;
            split_old(db, &key).await?;
            Ok::<_, String>(key)
        });
        Ok((db, key.await?))
    }
}

#[tauri::command]
pub(crate) async fn store_all(app: AppHandle, store: State<'_, Store>) -> R<HashMap<String, String>> {
    let (db, key) = store.unlocked(&app).await?;
    read_all(db, key).await
}

#[tauri::command]
pub(crate) async fn store_set(app: AppHandle, store: State<'_, Store>, key: String, value: String) -> R<()> {
    let (db, cipher) = store.unlocked(&app).await?;
    save(db, cipher, &key, &value).await
}

/// Deletes a list, or with `prefix` a whole kind. Needs no encryption key.
#[tauri::command]
pub(crate) async fn store_remove(app: AppHandle, store: State<'_, Store>, key: String, prefix: bool) -> R<()> {
    remove(store.db(&app).await?, &key, prefix).await
}

#[cfg(test)]
mod tests {
    use super::{cipher, has_old, open, read_all, remove, save, seal, split_old, unseal};

    #[test]
    fn sealed_values_are_bound_to_key_and_row() {
        let key = cipher(&[7; 32]).unwrap();
        let sealed = seal(&key, "a", "SELECT 'secret'").unwrap();
        assert!(!sealed.windows(6).any(|w| w == b"secret"));
        assert_ne!(sealed, seal(&key, "a", "SELECT 'secret'").unwrap()); // a fresh nonce each time
        assert_eq!(unseal(&key, "a", &sealed).unwrap(), "SELECT 'secret'");
        assert!(unseal(&key, "b", &sealed).is_err());
        assert!(unseal(&cipher(&[8; 32]).unwrap(), "a", &sealed).is_err());
        assert!(unseal(&key, "a", &sealed[..4]).is_err());
    }

    #[tokio::test]
    async fn lists_round_trip_and_old_table_moves_over() {
        let path = std::env::temp_dir().join(format!("querydb-store-test-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let key = cipher(&[1; 32]).unwrap();
        let db = open(&path).await.unwrap();
        // what the one-table build left behind
        sqlx::query("CREATE TABLE kv (key TEXT PRIMARY KEY, value BLOB NOT NULL)").execute(&db).await.unwrap();
        let old = seal(&key, "querydb.saved.c1", r#"[{"sql":"old"}]"#).unwrap();
        sqlx::query("INSERT INTO kv VALUES ('querydb.saved.c1', ?)").bind(old).execute(&db).await.unwrap();
        split_old(&db, &key).await.unwrap();
        assert!(!has_old(&db).await.unwrap());

        save(&db, &key, "querydb.history.c1", r#"[{"sql":"a"}]"#).await.unwrap();
        save(&db, &key, "querydb.history.c1", r#"[{"sql":"b"},{"sql":"a"}]"#).await.unwrap();
        save(&db, &key, "querydb.history.c2", r#"[{"sql":"c"}]"#).await.unwrap();
        assert!(save(&db, &key, "something.else", "[]").await.is_err());
        db.close().await;

        let db = open(&path).await.unwrap(); // as after a restart or an update
        let all = read_all(&db, &key).await.unwrap();
        assert_eq!(all["querydb.history.c1"], r#"[{"sql":"b"},{"sql":"a"}]"#);
        assert_eq!(all["querydb.saved.c1"], r#"[{"sql":"old"}]"#);

        remove(&db, "querydb.history.c1", false).await.unwrap();
        assert!(!read_all(&db, &key).await.unwrap().contains_key("querydb.history.c1"));
        remove(&db, "querydb.history.", true).await.unwrap();
        assert_eq!(read_all(&db, &key).await.unwrap().len(), 1); // the saved query
        db.close().await;
        std::fs::remove_file(path).unwrap();
    }
}
