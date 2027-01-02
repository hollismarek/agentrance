use tauri::{AppHandle, Manager};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(not(target_os = "linux"))]
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

const OPEN_APP: &str = "open-agentrance";
#[cfg(not(target_os = "linux"))]
const TARGET_KEY: &str = "agentranceTarget";

type ActivationHandler = fn(&AppHandle, Option<String>);

/// Register once in Tauri setup. The activation handler runs on the main thread.
pub fn enable_notification_activation(
    app: &AppHandle,
    action_title: &'static str,
    on_activate: ActivationHandler,
) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "linux")]
    {
        linux::enable(app, action_title, on_activate);
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let notification = app.notification();
        notification.register_action_types(vec![ActionType::builder(OPEN_APP)
            .actions(vec![Action::builder(OPEN_APP, action_title).build()])
            .build()])?;
        let app = app.clone();
        notification.on_action(move |action| {
            if !matches!(action.action_id(), "tap" | OPEN_APP) {
                return;
            }
            let target = action
                .notification()
                .and_then(|notification| notification.extra().get(TARGET_KEY))
                .and_then(|value| value.as_str())
                .map(str::to_owned);
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || {
                let Some(window) = handle.get_webview_window("main") else {
                    return;
                };
                let result = window
                    .show()
                    .and_then(|_| window.unminimize())
                    .and_then(|_| window.set_focus());
                if let Err(error) = result {
                    eprintln!("Unable to focus application from notification: {error}");
                }
                on_activate(&handle, target);
            }) {
                eprintln!("Unable to dispatch notification activation: {error}");
            }
        })?;
        Ok(())
    }
}

/// Deliver a notification only while the main window is unfocused. The target is
/// opaque to the delivery layer and is returned to the app when activated.
pub fn notify_in_background(
    app: &AppHandle,
    fallback_title: &'static str,
    message: &'static str,
    target: Option<String>,
) {
    let handle = app.clone();
    #[cfg(target_os = "linux")]
    if let Err(error) = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window("main") else {
            return;
        };
        if matches!(window.is_focused(), Ok(false)) {
            let title = window.title().unwrap_or_else(|_| fallback_title.into());
            linux::show(&window, &title, message, target);
        }
    }) {
        eprintln!("Unable to dispatch desktop notification: {error}");
    }

    #[cfg(not(target_os = "linux"))]
    tauri::async_runtime::spawn(async move {
        let Some(window) = handle.get_webview_window("main") else {
            return;
        };
        if !matches!(window.is_focused(), Ok(false)) {
            return;
        }
        let title = window.title().unwrap_or_else(|_| fallback_title.into());
        let mut notification = handle
            .notification()
            .builder()
            .title(title)
            .body(message)
            .action_type_id(OPEN_APP);
        if let Some(target) = target {
            notification = notification.extra(TARGET_KEY, target);
        }
        if let Err(error) = notification.show() {
            eprintln!("Unable to send desktop notification: {error}");
        }
    });
}

/// Enable WebKitGTK spellcheck using the desktop's preferred locales.
pub fn enable_spellcheck(_app: &AppHandle) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    if let Some(webview) = _app.get_webview_window("main") {
        use webkit2gtk::{WebContextExt, WebViewExt};

        webview.with_webview(|webview| {
            if let Some(context) = webview.inner().context() {
                let preferred = gtk::glib::language_names();
                let languages: Vec<_> = preferred
                    .iter()
                    .map(|name| name.as_str())
                    .filter(|name| *name != "C" && *name != "POSIX" && !name.contains(['.', '@']))
                    .collect();
                context.set_spell_checking_enabled(true);
                // Empty preferences let WebKit choose an installed dictionary.
                context.set_spell_checking_languages(&languages);
            }
        })?;
    }
    Ok(())
}

pub mod badge;
