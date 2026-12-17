#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod file;
mod project;
mod terminal;

use tauri::Manager;

fn main() {
    let mut context = tauri::generate_context!();
    if cfg!(debug_assertions) {
        let config = context.config_mut();
        config.identifier.push_str(".dev");
        config.product_name = Some("Agentrance IDE Development".into());
        for window in &mut config.app.windows {
            window.title = "Agentrance IDE — Development".into();
        }
    }

    // GTK3 uses the program name for the Wayland window's app ID.
    #[cfg(all(target_os = "linux", debug_assertions))]
    gtk::glib::set_prgname(Some(context.config().identifier.as_str()));

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(project::OpenProject::default())
        .manage(terminal::ProjectTerminal::default())
        .invoke_handler(tauri::generate_handler![
            project::open_project,
            project::list_project_folder,
            file::read_file,
            file::save_file,
            file::confirm_discard,
            terminal::start_terminal,
            terminal::write_terminal,
            terminal::resize_terminal,
            terminal::terminal_consumed,
            terminal::stop_terminal
        ])
        .setup(|app| {
            std::fs::create_dir_all(app.path().app_data_dir()?)?;
            Ok(())
        })
        .build(context)
        .expect("failed to build Agentrance IDE")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<terminal::ProjectTerminal>().stop(None);
            }
        });
}
