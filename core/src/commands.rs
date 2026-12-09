//! The Tauri commands the UI calls (see ui/lib/api.ts), except the window one.
use crate::conn::{find, keychain, load, save, Conn};
use crate::db::{files, mongo, Db, Grid, Opts};
use crate::session::{active, open_as, reopen, session, Active, Run, Running};
use crate::R;
use serde::Serialize;
use std::time::Instant;
use tauri::{AppHandle, State};

fn since_epoch() -> std::time::Duration {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap()
}

#[tauri::command]
pub(crate) async fn list_connections(app: AppHandle) -> R<Vec<Conn>> {
    load(&app)
}

/// `password`: None keeps the stored one, Some("") removes it.
#[tauri::command]
pub(crate) async fn save_connection(app: AppHandle, mut conn: Conn, password: Option<String>) -> R<Conn> {
    let mut all = load(&app)?;
    if conn.id.is_empty() {
        conn.id = format!("c{}", since_epoch().as_nanos());
    }
    if let Some(pw) = password {
        let id = conn.id.clone();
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
        .map_err(|e| e.to_string())??;
    }
    match all.iter_mut().find(|c| c.id == conn.id) {
        Some(c) => {
            conn.last_used = conn.last_used.or(c.last_used); // editing must not forget when it was last opened
            *c = conn.clone();
        }
        None => all.push(conn.clone()),
    }
    save(&app, &all)?;
    Ok(conn)
}

#[tauri::command]
pub(crate) async fn delete_connection(app: AppHandle, state: State<'_, Active>, id: String) -> R<()> {
    close_connection(state, id.clone()).await?; // if it's open
    let mut all = load(&app)?;
    all.retain(|c| c.id != id);
    save(&app, &all)?;
    let _ = keychain(&id).and_then(|e| e.delete_credential().map_err(|e| e.to_string()));
    Ok(())
}

/// Returns round-trip time in ms. `password`: None uses the stored one.
#[tauri::command]
pub(crate) async fn test_connection(conn: Conn, password: Option<String>) -> R<u128> {
    let pw = match password {
        Some(p) => p,
        None if !conn.id.is_empty() => crate::conn::password(&conn.id).await?,
        None => String::new(),
    };
    let t = Instant::now();
    let db = Db::connect(&conn, &pw).await?;
    let res = db.ping().await;
    db.close().await;
    res.map(|_| t.elapsed().as_millis())
}

#[tauri::command]
pub(crate) async fn open_connection(app: AppHandle, state: State<'_, Active>, id: String) -> R<Conn> {
    let mut conn = find(&app, &id)?;
    // Already open: just switch to it, keeping its database, schema and lock.
    let open = {
        let mut s = state.0.lock().unwrap();
        let open = s.all.contains_key(&id);
        if open {
            s.current = Some(id.clone());
        }
        open
    };
    if !open {
        // PROD-tagged connections open read-only; the workspace lock turns it off.
        open_as(&state, &conn, Opts { read_only: conn.tags.iter().any(|t| t == "PROD"), ..Opts::default() }).await?;
    }
    // remember for "Recent" (re-read so a save made meanwhile isn't lost)
    let mut all = load(&app)?;
    if let Some(c) = all.iter_mut().find(|c| c.id == id) {
        c.last_used = Some(since_epoch().as_secs());
        conn = c.clone();
    }
    save(&app, &all)?;
    Ok(conn)
}

/// Disconnects one open connection. If it was current, none is current until the next open_connection.
#[tauri::command]
pub(crate) async fn close_connection(state: State<'_, Active>, id: String) -> R<()> {
    let old = {
        let mut s = state.0.lock().unwrap();
        if s.current.as_deref() == Some(id.as_str()) {
            s.current = None;
        }
        s.all.remove(&id)
    };
    if let Some(old) = old {
        old.db.close().await;
    }
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct Databases {
    current: Option<String>,
    all: Vec<String>,
}

#[tauri::command]
pub(crate) async fn databases(state: State<'_, Active>) -> R<Databases> {
    let (current, all) = active(&state)?.databases().await?;
    Ok(Databases { current, all })
}

/// Reconnects to another database on the same server. The saved connection is unchanged.
#[tauri::command]
pub(crate) async fn use_database(app: AppHandle, state: State<'_, Active>, name: String) -> R<()> {
    reopen(&app, &state, |o| Opts { database: Some(name), schema: None, ..o }).await
}

#[tauri::command]
pub(crate) async fn schemas(state: State<'_, Active>) -> R<Databases> {
    let (current, all) = active(&state)?.schemas().await?;
    Ok(Databases { current, all })
}

/// Reconnects to the same database with another schema first on the search path (Postgres).
#[tauri::command]
pub(crate) async fn use_schema(app: AppHandle, state: State<'_, Active>, name: String) -> R<()> {
    reopen(&app, &state, |o| Opts { schema: Some(name), ..o }).await
}

#[tauri::command]
pub(crate) async fn set_read_only(app: AppHandle, state: State<'_, Active>, on: bool) -> R<()> {
    let conn = find(&app, &session(&state)?.0)?;
    if !on && conn.driver == "sqlite" && files::is_data(&conn.database) {
        return Err("CSV and Parquet data is read-only".into());
    }
    reopen(&app, &state, |o| Opts { read_only: on, ..o }).await
}

#[derive(Serialize)]
pub(crate) struct ServerInfo {
    version: Option<String>,
    size: Option<String>,   // bytes
    uptime: Option<String>, // seconds
    tls: Option<String>,    // this session's TLS protocol, "off", or None if unknown
    read_only: bool,
}

#[tauri::command]
pub(crate) async fn server_info(state: State<'_, Active>) -> R<ServerInfo> {
    let (_, opts) = session(&state)?;
    let [version, size, uptime, tls] = active(&state)?.info().await;
    Ok(ServerInfo { version, size, uptime, tls, read_only: opts.read_only })
}

/// Writes an export (CSV) to the path the user picked in the save dialog.
#[tauri::command]
pub(crate) fn save_text(path: String, text: String) -> R<()> {
    std::fs::write(path, text).map_err(|e| e.to_string())
}

/// Writes a binary export (a diagram's PNG) to the path the user picked in the save dialog.
#[tauri::command]
pub(crate) fn save_bytes(path: String, data: Vec<u8>) -> R<()> {
    std::fs::write(path, data).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn objects(state: State<'_, Active>) -> R<Grid> {
    active(&state)?.objects().await
}

#[tauri::command]
pub(crate) async fn structure(state: State<'_, Active>, table: String) -> R<Grid> {
    active(&state)?.structure(&table).await
}

#[tauri::command]
pub(crate) async fn indexes(state: State<'_, Active>, table: String) -> R<Grid> {
    active(&state)?.indexes(&table).await
}

#[derive(Serialize)]
pub(crate) struct Page {
    grid: Grid,
    total: Option<String>,
    ms: u128,
}

#[tauri::command]
pub(crate) async fn table_data(state: State<'_, Active>, table: String, limit: u32, offset: u32) -> R<Page> {
    let db = active(&state)?;
    let t = Instant::now();
    let (grid, total) = db.page(&table, limit, offset).await?;
    Ok(Page { grid, total, ms: t.elapsed().as_millis() })
}

#[tauri::command]
/// `limit`: rows to send back (0 = all). `total` is the result's full row count when it was cut short.
/// `run`: an id to stop this run with (cancel_query).
pub(crate) async fn run_query(state: State<'_, Active>, running: State<'_, Running>, sql: String, limit: u32, run: Option<String>) -> R<Page> {
    let db = active(&state)?;
    if matches!(db, Db::Mongo(..)) && session(&state)?.1.read_only && mongo::is_write(&sql) {
        return Err("This connection is read-only. Unlock it in the header to change data.".into());
    }
    let t = Instant::now();
    let limit = if limit == 0 { usize::MAX } else { limit as usize };
    let result = match &run {
        Some(id) => {
            running.0.lock().unwrap().insert(id.clone(), Run::default());
            let result = db.query_tracked(&sql, limit, |server_id| {
                let mut all = running.0.lock().unwrap();
                let r = all.get_mut(id).filter(|r| !r.cancelled)?;
                r.server = Some((db.clone(), server_id));
                Some(Forget(&running, id))
            }).await;
            running.0.lock().unwrap().remove(id);
            result
        }
        None => db.query_limited(&sql, limit).await,
    };
    let (grid, n) = result?;
    let total = (n > grid.rows.len()).then(|| n.to_string());
    Ok(Page { grid, total, ms: t.elapsed().as_millis() })
}

/// Drops a run's entry as soon as its query ends, so a late Stop can't hit whatever uses the connection next.
struct Forget<'a>(&'a Running, &'a str);

impl Drop for Forget<'_> {
    fn drop(&mut self) {
        self.0 .0.lock().unwrap().remove(self.1);
    }
}

/// Stops a run started by run_query; the run itself then returns an error. A run still waiting for the
/// connection is only marked, and gives up when its turn comes.
#[tauri::command]
pub(crate) async fn cancel_query(running: State<'_, Running>, run: String) -> R<()> {
    let server = running.0.lock().unwrap().get_mut(&run).and_then(|r| {
        r.cancelled = true;
        r.server.clone()
    });
    match server {
        Some((db, id)) => db.cancel(&id).await,
        None => Ok(()),
    }
}
