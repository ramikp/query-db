//! The open connections, and which one the workspace shows.
use crate::conn::{find, password, Conn};
use crate::db::{files, Db, Opts};
use crate::R;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::{collections::HashMap, sync::Mutex};
use tauri::{AppHandle, State};

/// Set from the Settings page: seconds a query may run (0: no limit), and whether open connections are pinged.
pub(crate) static QUERY_SECS: AtomicU64 = AtomicU64::new(300);
pub(crate) static KEEP_ALIVE: AtomicBool = AtomicBool::new(true);
/// Settings → Table: above this many rows a table's count is the database's estimate (0: always count exactly).
pub(crate) static ESTIMATE_OVER: AtomicU64 = AtomicU64::new(0);
/// Settings → Table: show PostGIS geometry as WKT text in a table's Data view.
pub(crate) static GEOM_WKT: AtomicBool = AtomicBool::new(true);

/// The open connections (by saved connection id) and which one the workspace shows. Every command works on `current`.
#[derive(Default)]
pub(crate) struct Active(pub(crate) Mutex<Sessions>);

#[derive(Default)]
pub(crate) struct Sessions {
    pub(crate) all: HashMap<String, Session>,
    pub(crate) current: Option<String>,
}

impl Sessions {
    pub(crate) fn current(&self) -> Option<&Session> {
        self.current.as_ref().and_then(|id| self.all.get(id))
    }
}

/// One open connection: saved connection id, its pool, and how it was opened (database, schema, read-only).
pub(crate) struct Session {
    pub(crate) id: String,
    pub(crate) db: Db,
    pub(crate) opts: Opts,
}

/// Query runs that can be stopped, by the id the UI gave each.
#[derive(Default)]
pub(crate) struct Running(pub(crate) Mutex<HashMap<String, Run>>);

#[derive(Default)]
pub(crate) struct Run {
    pub(crate) server: Option<(Db, String)>, // set once it has the connection
    pub(crate) cancelled: bool,
}

pub(crate) fn active(state: &State<Active>) -> R<Db> {
    state.0.lock().unwrap().current().map(|s| s.db.clone()).ok_or("Not connected".into())
}

pub(crate) fn session(state: &State<Active>) -> R<(String, Opts)> {
    state.0.lock().unwrap().current().map(|s| (s.id.clone(), s.opts.clone())).ok_or("Not connected".into())
}

/// Opens `conn` with `opts` and makes it current, replacing (and closing) its earlier session if it had one.
/// Other open connections stay open.
pub(crate) async fn open_as(state: &State<'_, Active>, conn: &Conn, mut opts: Opts) -> R<()> {
    opts.read_only |= conn.driver == "sqlite" && files::is_data(&conn.database); // see db/files.rs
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
pub(crate) async fn reopen(app: &AppHandle, state: &State<'_, Active>, f: impl FnOnce(Opts) -> Opts) -> R<()> {
    let (id, opts) = session(state)?;
    open_as(state, &find(app, &id)?, f(opts)).await
}
