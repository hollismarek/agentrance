use tauri::AppHandle;

pub fn enable_notification_activation(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    agentrance_desktop::enable_notification_activation(app, "Open Agentrance", |_, _| {})
}

pub fn notify_in_background(app: &AppHandle, message: &'static str) {
    agentrance_desktop::notify_in_background(app, "Agentrance", message, None);
}
