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
