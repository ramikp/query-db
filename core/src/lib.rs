mod commands;
mod conn;
mod db;
mod session;
mod window;

pub use conn::Conn;

type R<T> = Result<T, String>;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(session::Active::default())
        .manage(session::Running::default())
        .invoke_handler(tauri::generate_handler![
            window::fit_window,
            commands::save_text,
            commands::databases,
            commands::use_database,
            commands::schemas,
            commands::use_schema,
            commands::set_read_only,
            commands::server_info,
            commands::indexes,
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
            commands::cancel_query
        ])
        .run(tauri::generate_context!())
        .expect("error while running QueryDB");
}
