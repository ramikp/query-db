mod ai;
mod commands;
mod conn;
mod db;
mod session;
mod store;
mod window;

pub use conn::Conn;
use tauri::Manager;

type R<T> = Result<T, String>;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Two crypto providers are compiled in (ring, and aws-lc-rs via tiberius), so rustls won't pick one by itself:
    // choose ring for every TLS client before any of them is built.
    let _ = rustls::crypto::ring::default_provider().install_default();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(session::Active::default())
        .manage(session::Running::default())
        .manage(store::Store::default())
        .setup(|app| {
            // The main window starts hidden and the page shows it once painted. Safety net if that never happens.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(15));
                if let Some(w) = handle.get_webview_window("main") {
                    let _ = w.show();
                }
            });
            // Keep connection alive: ping every open connection now and then (Settings turns it off).
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                use std::{sync::atomic::Ordering::Relaxed, time::Duration};
                loop {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                    if !session::KEEP_ALIVE.load(Relaxed) {
                        continue;
                    }
                    let dbs: Vec<db::Db> = handle.state::<session::Active>().0.lock().unwrap().all.values().map(|s| s.db.clone()).collect();
                    for d in dbs {
                        let _ = tokio::time::timeout(Duration::from_secs(10), d.ping()).await; // a dead one shows when you next use it
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window::titlebar_color,
            commands::save_text,
            commands::save_bytes,
            commands::databases,
            commands::use_database,
            commands::schemas,
            commands::use_schema,
            commands::set_read_only,
            commands::set_limits,
            commands::server_info,
            commands::indexes,
            commands::ddl,
            commands::list_connections,
            commands::save_connection,
            commands::delete_connection,
            commands::test_connection,
            commands::open_connection,
            commands::close_connection,
            commands::objects,
            commands::structure,
            commands::table_data,
            commands::run_query,
            commands::cancel_query,
            ai::ai_set_key,
            ai::ai_chat,
            ai::ai_models,
            store::store_all,
            store::store_set,
            store::store_remove
        ])
        .run(tauri::generate_context!())
        .expect("error while running QueryDB");
}
