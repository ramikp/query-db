mod db;
mod mongo;

use db::{Db, Grid, Opts};
use serde::{Deserialize, Deserializer, Serialize};
use std::{collections::HashMap, path::PathBuf, sync::Mutex, time::Instant};
use tauri::{AppHandle, Manager, State};

/// A saved connection. The password never lives here: it is kept in the OS password store (keyring crate) under the id.
#[derive(Serialize, Deserialize, Clone)]
pub struct Conn {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub driver: String, // postgres | mysql | sqlite | mongodb
    #[serde(default)]
    pub kind: String, // what the user picked (e.g. Supabase), for display
    /// Labels like LOCAL / PROD or the user's own. Older files stored one as `"env": "LOCAL"`: read that too.
    #[serde(default, alias = "env", deserialize_with = "one_or_many")]
    pub tags: Vec<String>,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: String,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub database: String, // file path for sqlite
    #[serde(default)]
    pub srv: bool, // MongoDB: connect with mongodb+srv:// (DNS seed list, e.g. Atlas)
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

fn since_epoch() -> std::time::Duration {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap()
}

/// The open connections (by saved connection id) and which one the workspace shows. Every command works on `current`.
#[derive(Default)]
struct Active(Mutex<Sessions>);

#[derive(Default)]
struct Sessions {
    all: HashMap<String, Session>,
    current: Option<String>,
}

impl Sessions {
    fn current(&self) -> Option<&Session> {
        self.current.as_ref().and_then(|id| self.all.get(id))
    }
}

/// One open connection: saved connection id, its pool, and how it was opened (database, schema, read-only).
struct Session {
    id: String,
    db: Db,
    opts: Opts,
}

type R<T> = Result<T, String>;

fn store(app: &AppHandle) -> R<PathBuf> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("connections.json"))
}

fn load(app: &AppHandle) -> R<Vec<Conn>> {
    match std::fs::read(store(app)?) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

fn save(app: &AppHandle, all: &[Conn]) -> R<()> {
    let path = store(app)?;
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp"); // write-then-rename so a crash can't truncate the list
    std::fs::write(&tmp, serde_json::to_vec_pretty(all).unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(tmp, path).map_err(|e| e.to_string())
}

fn keychain(id: &str) -> R<keyring::Entry> {
    keyring::Entry::new("QueryDB", id).map_err(|e| e.to_string())
}

async fn password(id: &str) -> R<String> {
    let id = id.to_string();
    tauri::async_runtime::spawn_blocking(move || match keychain(&id)?.get_password() {
        Ok(p) => Ok(p),
        Err(keyring::Error::NoEntry) => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}

fn active(state: &State<Active>) -> R<Db> {
    state.0.lock().unwrap().current().map(|s| s.db.clone()).ok_or("Not connected".into())
}

fn session(state: &State<Active>) -> R<(String, Opts)> {
    state.0.lock().unwrap().current().map(|s| (s.id.clone(), s.opts.clone())).ok_or("Not connected".into())
}

fn find(app: &AppHandle, id: &str) -> R<Conn> {
    load(app)?.into_iter().find(|c| c.id == id).ok_or("Connection not found".into())
}

/// Opens `conn` with `opts` and makes it current, replacing (and closing) its earlier session if it had one.
/// Other open connections stay open.
async fn open_as(state: &State<'_, Active>, conn: &Conn, opts: Opts) -> R<()> {
    let db = Db::connect_in(conn, &password(&conn.id).await?, &opts).await?;
    let old = {
        let mut s = state.0.lock().unwrap();
        s.current = Some(conn.id.clone());
        s.all.insert(conn.id.clone(), Session { id: conn.id.clone(), db, opts })
    };
    if let Some(old) = old {
        old.db.close().await;
    }
    Ok(())
}

/// Reopens the current connection with changed `opts`.
async fn reopen(app: &AppHandle, state: &State<'_, Active>, f: impl FnOnce(Opts) -> Opts) -> R<()> {
    let (id, opts) = session(state)?;
    open_as(state, &find(app, &id)?, f(opts)).await
}

#[tauri::command]
async fn list_connections(app: AppHandle) -> R<Vec<Conn>> {
    load(&app)
}

/// `password`: None keeps the stored one, Some("") removes it.
#[tauri::command]
async fn save_connection(app: AppHandle, mut conn: Conn, password: Option<String>) -> R<Conn> {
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
async fn delete_connection(app: AppHandle, state: State<'_, Active>, id: String) -> R<()> {
    close_connection(state, id.clone()).await?; // if it's open
    let mut all = load(&app)?;
    all.retain(|c| c.id != id);
    save(&app, &all)?;
    let _ = keychain(&id).and_then(|e| e.delete_credential().map_err(|e| e.to_string()));
    Ok(())
}

/// Returns round-trip time in ms. `password`: None uses the stored one.
#[tauri::command]
async fn test_connection(conn: Conn, password: Option<String>) -> R<u128> {
    let pw = match password {
        Some(p) => p,
        None if !conn.id.is_empty() => self::password(&conn.id).await?,
        None => String::new(),
    };
    let t = Instant::now();
    let db = Db::connect(&conn, &pw).await?;
    let res = db.ping().await;
    db.close().await;
    res.map(|_| t.elapsed().as_millis())
}

#[tauri::command]
async fn open_connection(app: AppHandle, state: State<'_, Active>, id: String) -> R<Conn> {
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
async fn close_connection(state: State<'_, Active>, id: String) -> R<()> {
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
struct Databases {
    current: Option<String>,
    all: Vec<String>,
}

#[tauri::command]
async fn databases(state: State<'_, Active>) -> R<Databases> {
    let (current, all) = active(&state)?.databases().await?;
    Ok(Databases { current, all })
}

/// Reconnects to another database on the same server. The saved connection is unchanged.
#[tauri::command]
async fn use_database(app: AppHandle, state: State<'_, Active>, name: String) -> R<()> {
    reopen(&app, &state, |o| Opts { database: Some(name), schema: None, ..o }).await
}

#[tauri::command]
async fn schemas(state: State<'_, Active>) -> R<Databases> {
    let (current, all) = active(&state)?.schemas().await?;
    Ok(Databases { current, all })
}

/// Reconnects to the same database with another schema first on the search path (Postgres).
#[tauri::command]
async fn use_schema(app: AppHandle, state: State<'_, Active>, name: String) -> R<()> {
    reopen(&app, &state, |o| Opts { schema: Some(name), ..o }).await
}

#[tauri::command]
async fn set_read_only(app: AppHandle, state: State<'_, Active>, on: bool) -> R<()> {
    reopen(&app, &state, |o| Opts { read_only: on, ..o }).await
}

#[derive(Serialize)]
struct ServerInfo {
    version: Option<String>,
    size: Option<String>,   // bytes
    uptime: Option<String>, // seconds
    tls: Option<String>,    // this session's TLS protocol, "off", or None if unknown
    read_only: bool,
}

#[tauri::command]
async fn server_info(state: State<'_, Active>) -> R<ServerInfo> {
    let (_, opts) = session(&state)?;
    let [version, size, uptime, tls] = active(&state)?.info().await;
    Ok(ServerInfo { version, size, uptime, tls, read_only: opts.read_only })
}

/// Resizes the window with the macOS resize animation: `fill` takes the screen's visible area (menu bar and Dock
/// excluded), otherwise `w` × `h` points, centred. Tauri's own setSize jumps. Returns once the animation is over
/// (AppKit's animated setFrame runs to the end before returning), so the page can fade in at the final size.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn fit_window(window: tauri::WebviewWindow, w: f64, h: f64, fill: bool) -> R<()> {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    let ptr = window.ns_window().map_err(|e| e.to_string())? as usize;
    let (done, finished) = std::sync::mpsc::channel::<()>();
    window
        .run_on_main_thread(move || {
            let _done = done; // dropped when this returns: wakes the waiting side either way
            // SAFETY: Tauri's NSWindow for this window, alive while the window is; used on the main thread.
            let win = unsafe { &*(ptr as *const NSWindow) };
            let Some(screen) = win.screen() else { return };
            let vis = screen.visibleFrame();
            let frame = if fill {
                vis
            } else {
                let (w, h) = (w.min(vis.size.width), h.min(vis.size.height));
                NSRect::new(
                    NSPoint::new(vis.origin.x + (vis.size.width - w) / 2.0, vis.origin.y + (vis.size.height - h) / 2.0),
                    NSSize::new(w, h),
                )
            };
            // Home (small) shows only the close button; the full-screen pages get minimize and zoom back.
            for b in [NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton] {
                if let Some(btn) = win.standardWindowButton(b) {
                    btn.setHidden(!fill);
                }
            }
            win.setFrame_display_animate(frame, true, true);
        })
        .map_err(|e| e.to_string())?;
    let _ = tauri::async_runtime::spawn_blocking(move || finished.recv()).await;
    Ok(())
}

/// Windows / Linux: no animation to borrow; maximize, or set the size and centre.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn fit_window(window: tauri::WebviewWindow, w: f64, h: f64, fill: bool) -> R<()> {
    let e = |e: tauri::Error| e.to_string();
    window.set_minimizable(fill).map_err(e)?;
    window.set_maximizable(fill).map_err(e)?;
    if fill {
        return window.maximize().map_err(e);
    }
    window.unmaximize().map_err(e)?;
    window.set_size(tauri::LogicalSize::new(w, h)).map_err(e)?;
    window.center().map_err(e)
}

/// Writes an export (CSV) to the path the user picked in the save dialog.
#[tauri::command]
fn save_text(path: String, text: String) -> R<()> {
    std::fs::write(path, text).map_err(|e| e.to_string())
}

#[tauri::command]
async fn objects(state: State<'_, Active>) -> R<Grid> {
    active(&state)?.objects().await
}

#[tauri::command]
async fn structure(state: State<'_, Active>, table: String) -> R<Grid> {
    active(&state)?.structure(&table).await
}

#[tauri::command]
async fn indexes(state: State<'_, Active>, table: String) -> R<Grid> {
    active(&state)?.indexes(&table).await
}

#[derive(Serialize)]
struct Page {
    grid: Grid,
    total: Option<String>,
    ms: u128,
}

#[tauri::command]
async fn table_data(state: State<'_, Active>, table: String, limit: u32, offset: u32) -> R<Page> {
    let db = active(&state)?;
    let t = Instant::now();
    let (grid, total) = db.page(&table, limit, offset).await?;
    Ok(Page { grid, total, ms: t.elapsed().as_millis() })
}

#[tauri::command]
/// `limit`: rows to send back (0 = all). `total` is the result's full row count when it was cut short.
async fn run_query(state: State<'_, Active>, sql: String, limit: u32) -> R<Page> {
    let db = active(&state)?;
    if matches!(db, Db::Mongo(..)) && session(&state)?.1.read_only && mongo::is_write(&sql) {
        return Err("This connection is read-only. Unlock it in the header to change data.".into());
    }
    let t = Instant::now();
    let (grid, n) = db.query_limited(&sql, if limit == 0 { usize::MAX } else { limit as usize }).await?;
    let total = (n > grid.rows.len()).then(|| n.to_string());
    Ok(Page { grid, total, ms: t.elapsed().as_millis() })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Active::default())
        .invoke_handler(tauri::generate_handler![
            fit_window,
            save_text,
            databases,
            use_database,
            schemas,
            use_schema,
            set_read_only,
            server_info,
            indexes,
            list_connections,
            save_connection,
            delete_connection,
            test_connection,
            open_connection,
            close_connection,
            objects,
            structure,
            table_data,
            run_query
        ])
        .run(tauri::generate_context!())
        .expect("error while running QueryDB");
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
