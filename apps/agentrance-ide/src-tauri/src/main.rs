#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod chat;
mod chat_history;
mod clipboard;
mod file;
mod file_preview;
mod extensions;
mod project;
mod search;
mod terminal;

use tauri::{Emitter, Manager};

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
        .plugin(tauri_plugin_notification::init())
        .manage(project::OpenProject::default())
        .manage(chat::Chat::default())
        .manage(terminal::ProjectTerminal::default())
        .manage(extensions::WorkerProbe::default())
        .invoke_handler(tauri::generate_handler![
            extensions::test_extension_worker,
            extensions::cancel_worker_probe,
            extensions::list_extensions,
            extensions::add_extension,
            extensions::update_extension,
            project::select_project,
            project::create_workspace_folder,
            project::open_project,
            project::forget_saved_project,
            project::confirm_workspace_switch,
            project::list_project_folder,
            search::search_project,
            file::create_project_entry,
            file::trash_project_file,
            file::read_file,
            file::save_file,
            file::confirm_unsaved_files,
            terminal::start_terminal,
            terminal::write_terminal,
            terminal::resize_terminal,
            terminal::terminal_consumed,
            terminal::stop_terminal,
            chat::load_ide_providers,
            chat::save_ide_providers,
            chat::discover_ide_providers,
            chat::open_chat,
            agentrance_desktop::badge::set_pending_approval_badge,
            chat_history::list_chat_history,
            chat_history::read_chat_history,
            chat_history::read_chat_reply,
            chat::prompt_chat,
            clipboard::copy_text,
            chat_history::set_chat_bookmark,
            chat::set_chat_selection,
            chat::chat_process_memory,
            chat::cancel_chat,
            chat::decide_chat_permission,
            chat::close_chat,
            chat::confirm_chat_close,
            chat::open_chat_link
        ])
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            app.manage(chat_history::ChatHistory::open(&data_dir.join("chat-history.sqlite3"))?);
            agentrance_desktop::enable_notification_activation(
                app.handle(),
                "Open Agentrance IDE",
                |app, target| {
                    if let Some(id) = target {
                        let _ = app.emit_to("main", "chat-notification-activated", id);
                    }
                },
            )?;
            agentrance_desktop::enable_spellcheck(app.handle())?;
            Ok(())
        })
        .build(context)
        .expect("failed to build Agentrance IDE")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = agentrance_desktop::badge::set_pending_approval_badge(window, 0);
                }
                app.state::<extensions::WorkerProbe>().cancel();
                app.state::<terminal::ProjectTerminal>().stop(None);
                let history = app.state::<chat_history::ChatHistory>();
                for id in app.state::<chat::Chat>().close(None) {
                    if let Err(error) = history.discard_empty(&id) {
                        eprintln!("Could not clean up empty chat history: {error}");
                    }
                }
            }
        });
}
