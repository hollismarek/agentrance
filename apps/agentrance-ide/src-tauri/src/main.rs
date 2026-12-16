#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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
        .setup(|app| {
            std::fs::create_dir_all(app.path().app_data_dir()?)?;
            Ok(())
        })
        .run(context)
        .expect("failed to run Agentrance IDE");
}
