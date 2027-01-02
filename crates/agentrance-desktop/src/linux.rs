use gtk::{
    gio::{self, prelude::*},
    glib::{variant::ToVariant, GString},
    prelude::{GtkWindowExt, WidgetExt},
};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, WebviewWindow};

const SERVICE: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
use super::{ActivationHandler, OPEN_APP};

#[derive(Default)]
struct Notifications(VecDeque<Notification>);
struct Notification {
    owner: GString,
    id: u32,
    token: Option<String>,
    target: Option<String>,
}

impl Notifications {
    fn remember(&mut self, owner: GString, id: u32, target: Option<String>) {
        self.take(owner.as_str(), id);
        if self.0.len() == 128 {
            self.0.pop_front();
        }
        self.0.push_back(Notification {
            owner,
            id,
            token: None,
            target,
        });
    }

    fn set_token(&mut self, owner: &str, id: u32, token: String) {
        if let Some(entry) = self
            .0
            .iter_mut()
            .find(|entry| entry.owner == owner && entry.id == id)
        {
            entry.token = Some(token);
        }
    }

    fn take(&mut self, owner: &str, id: u32) -> Option<Notification> {
        let index = self
            .0
            .iter()
            .position(|entry| entry.owner == owner && entry.id == id)?;
        self.0.remove(index)
    }
}

struct NotificationServer {
    action_title: &'static str,
    proxy: gio::DBusProxy,
    pending: Arc<Mutex<Notifications>>,
}

pub(super) fn enable(app: &AppHandle, action_title: &'static str, on_activate: ActivationHandler) {
    let proxy = match gio::DBusProxy::for_bus_sync(
        gio::BusType::Session,
        gio::DBusProxyFlags::DO_NOT_LOAD_PROPERTIES
            | gio::DBusProxyFlags::DO_NOT_AUTO_START_AT_CONSTRUCTION,
        None,
        SERVICE,
        PATH,
        SERVICE,
        gio::Cancellable::NONE,
    ) {
        Ok(proxy) => proxy,
        Err(error) => {
            eprintln!("Unable to connect to the desktop notification server: {error}");
            return;
        }
    };
    let pending = Arc::new(Mutex::new(Notifications::default()));
    let tracked = pending.clone();
    let handle = app.clone();
    proxy.connect_g_signal(move |_proxy, sender, signal, data| {
        let Some(owner) = sender else { return };
        let mut tracked = tracked.lock().unwrap_or_else(|e| e.into_inner());
        match signal {
            "ActivationToken" => {
                if let Some((id, token)) = data.get::<(u32, String)>() {
                    tracked.set_token(owner, id, token);
                }
            }
            "ActionInvoked" => {
                let Some((id, action)) = data.get::<(u32, String)>() else {
                    return;
                };
                if !matches!(action.as_str(), "default" | OPEN_APP) {
                    return;
                }
                let notification = tracked.take(owner, id);
                drop(tracked);
                if let Some(notification) = notification {
                    activate(&handle, notification.token.as_deref());
                    on_activate(&handle, notification.target);
                }
            }
            "NotificationClosed" => {
                if let Some((id, _)) = data.get::<(u32, u32)>() {
                    tracked.take(owner, id);
                }
            }
            _ => {}
        }
    });
    app.manage(NotificationServer {
        action_title,
        proxy,
        pending,
    });
}

pub(super) fn show(window: &WebviewWindow, title: &str, message: &str, target: Option<String>) {
    let app = window.app_handle();
    let Some(server) = app.try_state::<NotificationServer>() else {
        return;
    };
    let proxy = server.proxy.clone();
    let owner = proxy.name_owner();
    let pending = server.pending.clone();
    let hints = std::collections::HashMap::from([(
        "desktop-entry",
        app.config().identifier.as_str().to_variant(),
    )]);
    let actions = ["default", "", OPEN_APP, server.action_title];
    let args = (
        title,
        0u32,
        "",
        title,
        message,
        actions.as_slice(),
        hints,
        -1i32,
    )
        .to_variant();
    server.proxy.call(
        "Notify",
        Some(&args),
        gio::DBusCallFlags::NONE,
        5000,
        gio::Cancellable::NONE,
        move |result| match result {
            Ok(reply) => {
                let current = proxy.name_owner();
                if owner.is_some() && owner != current {
                    return;
                }
                if let (Some(owner), Some((id,))) = (current, reply.get::<(u32,)>()) {
                    pending.lock().unwrap_or_else(|e| e.into_inner()).remember(
                        owner,
                        id,
                        target.clone(),
                    );
                }
            }
            Err(error) => eprintln!("Unable to send desktop notification: {error}"),
        },
    );
}

fn activate(app: &AppHandle, token: Option<&str>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(window) = window.gtk_window() else {
        return;
    };
    window.show();
    window.deiconify();
    let surface = WidgetExt::window(&window);
    if let (Some(token), Some(surface)) = (token.filter(|token| !token.is_empty()), surface) {
        // GDK's Wayland backend submits this token to xdg_activation_v1 for
        // the existing surface. A generic focus request lacks that token.
        surface.set_startup_id(token);
        if surface.display().type_().name() == "GdkWaylandDisplay" {
            return;
        }
    }
    window.present();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activation_token_is_scoped_to_each_notification_and_server() {
        let mut notifications = Notifications::default();
        notifications.remember(":1.10".into(), 134, Some("chat-a".into()));
        notifications.remember(":1.10".into(), 135, Some("chat-b".into()));
        notifications.set_token(":1.11", 134, "different-server".into());
        notifications.set_token(":1.10", 136, "untracked-notification".into());
        assert!(notifications.take(":1.11", 134).is_none());
        assert!(notifications.take(":1.10", 136).is_none());
        notifications.set_token(":1.10", 134, "kwin-token".into());
        let second = notifications.take(":1.10", 135).unwrap();
        assert_eq!(second.token, None);
        assert_eq!(second.target.as_deref(), Some("chat-b"));
        let first = notifications.take(":1.10", 134).unwrap();
        assert_eq!(first.token.as_deref(), Some("kwin-token"));
        assert_eq!(first.target.as_deref(), Some("chat-a"));
        assert!(notifications.take(":1.10", 134).is_none());
    }
}
