use tauri::{AppHandle, Manager, WebviewWindow};
#[cfg(not(target_os = "linux"))]
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

#[cfg(not(target_os = "linux"))]
const OPEN_APP: &str = "open-agentrance";

#[cfg(target_os = "linux")]
mod linux;

#[cfg(target_os = "linux")]
pub fn enable_notification_activation(app: &AppHandle) {
    linux::enable(app);
}

#[cfg(not(target_os = "linux"))]
pub fn enable_notification_activation(app: &AppHandle) -> tauri_plugin_notification::Result<()> {
    let notification = app.notification();
    notification.register_action_types(vec![ActionType::builder(OPEN_APP)
        .actions(vec![Action::builder(OPEN_APP, "Open Agentrance").build()])
        .build()])?;
    let app = app.clone();
    notification.on_action(move |action| {
        if !matches!(action.action_id(), "tap" | OPEN_APP) {
            return;
        }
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
                eprintln!("Unable to focus Agentrance from notification: {error}");
            }
        }) {
            eprintln!("Unable to dispatch notification activation: {error}");
        }
    })
}

#[cfg(target_os = "linux")]
pub fn notify_in_background(app: &AppHandle, message: &'static str) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window("main") else {
            return;
        };
        if matches!(window.is_focused(), Ok(false)) {
            let title = window.title().unwrap_or_else(|_| "Agentrance".into());
            linux::show(&window, &title, message);
        }
    }) {
        eprintln!("Unable to dispatch desktop notification: {error}");
    }
}

#[cfg(not(target_os = "linux"))]
pub fn notify_in_background(app: &AppHandle, message: &'static str) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        if !matches!(window.is_focused(), Ok(false)) {
            return;
        }
        let title = window.title().unwrap_or_else(|_| "Agentrance".into());
        if let Err(error) = app
            .notification()
            .builder()
            .title(title)
            .body(message)
            .action_type_id(OPEN_APP)
            .show()
        {
            eprintln!("Unable to send desktop notification: {error}");
        }
    });
}

#[tauri::command]
pub fn set_pending_approval_badge(window: WebviewWindow, count: u32) -> Result<(), String> {
    set_badge(&window, count)
}

#[cfg(target_os = "macos")]
fn set_badge(window: &WebviewWindow, count: u32) -> Result<(), String> {
    window
        .set_badge_count((count != 0).then_some(i64::from(count)))
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
fn set_badge(window: &WebviewWindow, count: u32) -> Result<(), String> {
    use gtk::{gio, glib::variant::ToVariant};
    use std::collections::HashMap;

    // The snapshot installer uses the channel identifier as its desktop file
    // name. Tauri's native bundles use the package name.
    let app = window.app_handle();
    let mut desktop_names = vec![app.config().identifier.as_str()];
    if !cfg!(debug_assertions) {
        desktop_names.push(app.package_info().name.as_str());
    }
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
        .map_err(|e| e.to_string())?;
    let properties = HashMap::from([
        ("count", i64::from(count).to_variant()),
        ("count-visible", (count != 0).to_variant()),
    ]);
    for name in desktop_names {
        let update = (format!("application://{name}.desktop"), &properties).to_variant();
        bus.emit_signal(
            None,
            "/local/agentdesk/LauncherEntry",
            "com.canonical.Unity.LauncherEntry",
            "Update",
            Some(&update),
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn set_badge(window: &WebviewWindow, count: u32) -> Result<(), String> {
    let icon = (count != 0).then(|| tauri::image::Image::new_owned(badge_pixels(count), 16, 16));
    window.set_overlay_icon(icon).map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
fn badge_pixels(count: u32) -> Vec<u8> {
    // Three-by-five pixel glyphs stay readable in a 16px taskbar overlay.
    const GLYPHS: [[u8; 5]; 11] = [
        [7, 5, 5, 5, 7],
        [2, 6, 2, 2, 7],
        [7, 1, 7, 4, 7],
        [7, 1, 7, 1, 7],
        [5, 5, 7, 1, 1],
        [7, 4, 7, 1, 7],
        [7, 4, 7, 5, 7],
        [7, 1, 2, 2, 2],
        [7, 5, 7, 5, 7],
        [7, 5, 7, 1, 7],
        [0, 2, 7, 2, 0],
    ];
    let label = if count > 99 {
        "99+".into()
    } else {
        count.to_string()
    };
    let mut pixels = vec![0u8; 16 * 16 * 4];
    for y in 0usize..16 {
        for x in 0usize..16 {
            if (2 * x as i32 - 15).pow(2) + (2 * y as i32 - 15).pow(2) <= 238 {
                let offset = (y * 16 + x) * 4;
                pixels[offset..offset + 4].copy_from_slice(&[156, 42, 24, 255]);
            }
        }
    }
    let width = label.len() * 4 - 1;
    for (i, glyph) in label.bytes().enumerate() {
        let index = if glyph == b'+' {
            10
        } else {
            usize::from(glyph - b'0')
        };
        for (row, mask) in GLYPHS[index].iter().enumerate() {
            for col in 0..3 {
                if mask & (4 >> col) != 0 {
                    let x = (16 - width) / 2 + i * 4 + col;
                    let offset = ((row + 5) * 16 + x) * 4;
                    pixels[offset..offset + 4].copy_from_slice(&[255; 4]);
                }
            }
        }
    }
    pixels
}
