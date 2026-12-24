#![cfg_attr(all(target_os = "windows", not(debug_assertions)), windows_subsystem = "windows")]

mod platform;
use agentrance_acp::discovery;
mod attachments;
mod channel;
use agentrance_acp::settings;
mod workspace;
use agentrance_acp::acp;
mod clipboard;
mod storage;
mod event_delivery;
mod desktop_attention;
mod backup;
mod provider_sessions;
mod provider_sign_in;
mod connection_diagnostics;
mod project_brief;
mod git_diff;
mod project_file;
mod project_editor;
mod project_terminal;
mod project_search;
mod external_link;
mod project_browser;
mod history_search;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
};
use tauri::{Emitter, Manager};
use agentrance_acp::Provider;
struct AppState {
    profile: std::path::PathBuf,
    recovery_guard: std::sync::atomic::AtomicBool,
    clients: tokio::sync::Mutex<HashMap<String, Arc<acp::Client>>>,
    db: Mutex<Connection>,
    connecting: Mutex<HashSet<String>>,
    // Retain suppression markers for this app run: killing a provider does not
    // synchronously join its reader task or drain in-flight command callbacks.
    // Reclamation must await all producers; removing at commit is unsafe.
    deleted: Mutex<HashSet<String>>,
}
#[tauri::command]
fn enable_workspace_recovery_guard(app: tauri::AppHandle) {
    app.state::<AppState>().recovery_guard.store(true, std::sync::atomic::Ordering::SeqCst);
}
#[tauri::command]
fn finish_app_exit(app: tauri::AppHandle) {
    app.state::<AppState>().recovery_guard.store(false, std::sync::atomic::Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = desktop_attention::set_pending_approval_badge(window, 0);
    }
    app.exit(0);
}
fn event(app: &tauri::AppHandle, id: &str, kind: &str, data: Value) {
    // The standalone transcript already expires approvals on the recorded done event.
    if kind == "permissions_cleared" {
        return;
    }
    if kind == "mcp_status" {
        let _ = app.emit("mcp-status-changed", id);
        return;
    }
    let saved = record_event(app, id, kind, data);
    if kind == "permission" && saved.is_some() {
        desktop_attention::notify_in_background(app, "A conversation is waiting for your approval.");
    }
}
fn record_event(app: &tauri::AppHandle, id: &str, kind: &str, data: Value) -> Option<i64> {
    let remember = kind == "agent_state_live";
    let kind = if remember { "agent_state" } else { kind };
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    let state = app.state::<AppState>();
    let payload = json!({"session":id,"kind":kind,"data":data,"at":at});
    // The database lock covers only persistence. Sequence numbers let the UI
    // merge concurrent emissions in database order without holding it during IPC.
    let saved = {
        let db = state.db.lock().map_err(|e| e.to_string());
        match db {
            Ok(db) => {
                // Late notifications from a stopped/deleted process must not
                // recreate activity rows after deletion commits.
                if state
                    .deleted
                    .lock()
                    .map(|ids| ids.contains(id))
                    .unwrap_or(true)
                {
                    return None;
                }
                storage::record_activity(&db, id, kind, &data, at, remember).map_err(|e| e.to_string())
            }
            Err(e) => Err(e),
        }
    };
    event_delivery::publish(kind, payload, saved, |name,payload| { let _ = app.emit(name,payload); })
}
#[tauri::command]
fn load_provider_settings(app: tauri::AppHandle) -> Result<Option<String>, String> {
    settings::load(&app.state::<AppState>().profile)
}
#[tauri::command]
fn save_provider_settings(app: tauri::AppHandle, raw: String) -> Result<(), String> {
    settings::save(&app.state::<AppState>().profile, &raw)
}
#[tauri::command]
fn load_workspace(app: tauri::AppHandle) -> Result<Option<String>, String> {
    workspace::load(&app.state::<AppState>().profile)
}
#[tauri::command]
fn save_workspace(app: tauri::AppHandle, raw: String) -> Result<(), String> {
    workspace::save(&app.state::<AppState>().profile, &raw)
}
#[tauri::command]
async fn create_backup(app: tauri::AppHandle, destination: std::path::PathBuf) -> Result<(), String> {
    let profile = app.state::<AppState>().profile.clone();
    tauri::async_runtime::spawn_blocking(move || backup::create(&profile, &destination))
        .await.map_err(|error| error.to_string())?
}
#[tauri::command]
async fn stage_backup_restore(app: tauri::AppHandle, archive: std::path::PathBuf) -> Result<(), String> {
    let root = app.path().app_data_dir().map_err(|error| error.to_string())?;
    let profile = app.state::<AppState>().profile.clone();
    tauri::async_runtime::spawn_blocking(move || backup::restore(&root, &profile, &archive))
        .await.map_err(|error| error.to_string())?
}
#[tauri::command]
fn backup_profile_status(app: tauri::AppHandle) -> Result<backup::ProfileStatus, String> {
    let root = app.path().app_data_dir().map_err(|error| error.to_string())?;
    backup::profile_status(&root)
}
#[tauri::command]
fn cancel_backup_restore(app: tauri::AppHandle) -> Result<(), String> {
    backup::cancel_restore(&app.path().app_data_dir().map_err(|error| error.to_string())?)
}
#[tauri::command]
fn stage_previous_profile(app: tauri::AppHandle) -> Result<(), String> {
    backup::stage_previous(&app.path().app_data_dir().map_err(|error| error.to_string())?)
}
#[tauri::command]
async fn discover_providers(app: tauri::AppHandle) -> Result<Vec<Provider>,String> {
    let home=app.path().home_dir().map_err(|e|e.to_string())?;
    static GATE:tokio::sync::Semaphore=tokio::sync::Semaphore::const_new(1);
    let permit=GATE.try_acquire().map_err(|_|"Provider detection is still running. You can configure providers manually.".to_string())?;
    let scan=tauri::async_runtime::spawn_blocking(move||{let _permit=permit;discovery::discover(&home)});
    tokio::time::timeout(std::time::Duration::from_secs(3),scan).await
        .map_err(|_|"Provider detection timed out. Add a provider manually or check again.".to_string())?
        .map_err(|e|e.to_string())
}
#[tauri::command]
fn app_channel() -> &'static str {
    if cfg!(debug_assertions) { "Development" } else { "Stable" }
}
#[tauri::command]
fn startup_directory() -> Result<String, String> {
    // Installed apps must ask for a project, not assume the launcher directory.
    if !cfg!(debug_assertions) { return Ok(String::new()); }
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    // Tauri's development runner starts in src-tauri. Use the project root there.
    let project = if cwd.file_name().is_some_and(|name| name == "src-tauri")
        && cwd.join("tauri.conf.json").is_file()
    {
        cwd.parent().unwrap_or(&cwd)
    } else {
        &cwd
    };
    let app = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let project = if project == app {
        app.ancestors().nth(2).unwrap_or(project)
    } else {
        project
    };
    Ok(project.to_string_lossy().into_owned())
}
#[tauri::command]
fn validate_project(path: String) -> Result<String, String> {
    platform::project_directory(std::path::Path::new(&path))
}
#[tauri::command]
async fn new_session(app: tauri::AppHandle, mut provider: Provider) -> Result<String, String> {
    let cwd = std::path::Path::new(&provider.cwd);
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("Choose an existing absolute project folder before starting the session".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    provider.cwd = platform::project_directory(std::path::Path::new(&provider.cwd))?;
    let client = acp::Client::start_transport(&provider, {
        let app = app.clone();
        let id = id.clone();
        Arc::new(move |kind, data| event(&app, &id, kind, data))
    }).await?;
    let init=client.initialize().await?;
    *client.prompt_caps.lock().map_err(|e|e.to_string())?=init["agentCapabilities"]["promptCapabilities"].clone();
    if init["protocolVersion"] != 1 {
        return Err("Provider did not negotiate ACP v1".into());
    }
    let session = client
        .request("session/new", json!({"cwd":provider.cwd,"mcpServers":[]}))
        .await?;
    let remote = session["sessionId"]
        .as_str()
        .ok_or("Missing sessionId")?
        .to_string();
    *client.remote.lock().await = remote;
    let agent_state = client.agent_snapshot()?;
    let state = app.state::<AppState>();
    state
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .execute(
            "INSERT INTO sessions(id,provider,cwd,remote_id,provider_id) VALUES(?1,?2,?3,?4,?5)",
            params![
                id,
                provider.name,
                provider.cwd,
                session["sessionId"].as_str(),
                provider.id
            ],
        )
        .map_err(|e| e.to_string())?;
    event(&app, &id, "identity", client.recorded_handshake(init));
    event(&app, &id, "agent_state", agent_state);
    client.enable_live_selections();
    client.publish_slash_commands().await;
    state.clients.lock().await.insert(id.clone(), client);
    Ok(id)
}
// Reserve a local session while reconnecting, without serializing other chats.
struct Connecting<'a> {
    state: &'a AppState,
    id: String,
}
impl Drop for Connecting<'_> {
    fn drop(&mut self) {
        if let Ok(mut ids) = self.state.connecting.lock() {
            ids.remove(&self.id);
        }
    }
}
#[tauri::command]
async fn resume_session(
    app: tauri::AppHandle,
    id: String,
    mut provider: Provider,
    replace_live: Option<bool>,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    {
        let mut ids = state.connecting.lock().map_err(|e| e.to_string())?;
        if !ids.insert(id.clone()) {
            return Err("This conversation is already reconnecting".into());
        }
    }
    let _reservation = Connecting {
        state: &state,
        id: id.clone(),
    };
    let (saved, preferences) = {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        let saved = storage::connection(&db, &id).map_err(|e| e.to_string())?;
        let preferences = storage::agent_preferences(&db, &id).map_err(|e| e.to_string())?;
        (saved, preferences)
    };
    let remote=saved.remote_id.ok_or("This older conversation has no saved provider session ID. It remains readable, but cannot be continued. New chats now save the information needed to resume.")?;
    if let Some(provider_id) = saved.provider_id {
        if provider.id != provider_id {
            return Err(
                "Use this conversation's original provider configuration to continue".into(),
            );
        }
    } else if provider.name != saved.provider {
        return Err("Use this conversation's original provider to continue".into());
    }
    {
        let mut clients = state.clients.lock().await;
        if let Some(old) = clients.get(&id).filter(|client| client.is_connected()).cloned() {
            if !replace_live.unwrap_or(false) {
                return Ok(());
            }
            let _idle = old.turn.try_lock().map_err(|_| "Wait for the current response to finish before reconnecting")?;
            old.shutdown();
            event(&app, &id, "session_closed", Value::Null);
        }
        if let Some(old) = clients.remove(&id) {
            old.shutdown();
        }
    }
    // Always use the saved conversation's original root, even if provider defaults changed.
    provider.cwd = saved.cwd;
    if !std::path::Path::new(&provider.cwd).is_absolute()
        || !std::path::Path::new(&provider.cwd).is_dir()
    {
        return Err(format!("The conversation's original project directory '{}' is unavailable. Restore the directory at this path to continue this chat. If the project moved, update Settings and start a new session there; changing settings does not relocate saved conversations.", provider.cwd));
    }
    provider.cwd = platform::project_directory(std::path::Path::new(&provider.cwd))?;
    // Keep the preference separate from transient defaults reported during reconnect.
    {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        storage::save_agent_preferences(&db, &id, &preferences).map_err(|e| e.to_string())?;
    }
    let resume_warning = Arc::new(Mutex::new(ResumeModelWarning::default()));
    let pending_warning = resume_warning.clone();
    let event_app = app.clone();
    let event_id = id.clone();
    let saved_model = preferences.model.clone();
    let client = acp::Client::start_transport(&provider, Arc::new(move |kind, data| {
        if let ("delta", Some(model), Some(text)) = (kind, saved_model.as_deref(), data.as_str()) {
            if let Ok(mut pending) = pending_warning.lock() {
                if pending.push(text, model) {
                    return;
                }
                if !pending.text.is_empty() {
                    event(&event_app, &event_id, "delta", json!(std::mem::take(&mut pending.text)));
                }
            }
        }
        event(&event_app, &event_id, kind, data);
    })).await?;
    let init=client.initialize().await?;
    *client.prompt_caps.lock().map_err(|e|e.to_string())?=init["agentCapabilities"]["promptCapabilities"].clone();
    if init["protocolVersion"] != 1 {
        return Err("Provider did not negotiate ACP v1".into());
    }
    if let Ok(mut pending) = resume_warning.lock() {
        pending.active = true;
    }
    let restored = client.restore(&init, &remote, &provider.cwd).await;
    let selection_warnings = if restored.is_ok() { client.restore_preferences(&preferences).await } else { Vec::new() };
    let snapshot = client.agent_snapshot();
    let confirmed = snapshot.as_ref().ok().and_then(|state| state["model"]["current"].as_str());
    if let Ok(mut pending) = resume_warning.lock() {
        let restored_model = restored.is_ok() && confirmed.is_some() && confirmed == preferences.model.as_deref();
        if let Some(warning) = pending.finish(preferences.model.as_deref(), restored_model) {
            event(&app, &id, "delta", json!(warning));
        }
    }
    restored.map_err(|e| format!("Could not continue this conversation: {e}"))?;
    record_model_change(&app, &id, preferences.model.as_deref(), confirmed);
    state
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .execute(
            "UPDATE sessions SET provider_id=?1 WHERE id=?2",
            params![provider.id, id],
        )
        .map_err(|e| e.to_string())?;
    let agent_state = snapshot?;
    event(&app, &id, "connection_started", client.recorded_handshake(init));
    event(&app, &id, "agent_state", agent_state);
    client.enable_live_selections();
    client.publish_slash_commands().await;
    state.clients.lock().await.insert(id.clone(), client);
    if !selection_warnings.is_empty() {
        let _ = app.emit("history-error", selection_warnings.join("\n"));
    }
    Ok(())
}
#[tauri::command]
async fn set_agent(app: tauri::AppHandle, id: String, agent_id: String) -> Result<(), String> {
    let client = app
        .state::<AppState>()
        .clients
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or("Continue this conversation before choosing an agent")?;
    client.set_agent(&agent_id).await?;
    if !app
        .state::<AppState>()
        .clients
        .lock()
        .await
        .get(&id)
        .is_some_and(|current| Arc::ptr_eq(current, &client))
    {
        return Err("The conversation connection closed during the agent switch".into());
    }
    Ok(())
}
#[tauri::command]
async fn set_model(app: tauri::AppHandle, id: String, model_id: String) -> Result<(), String> {
    let client = app
        .state::<AppState>()
        .clients
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or("Continue this conversation before choosing a model")?;
    let before = client.agent_snapshot()?;
    let after = client.set_model(&model_id).await?;
    if !app
        .state::<AppState>()
        .clients
        .lock()
        .await
        .get(&id)
        .is_some_and(|current| Arc::ptr_eq(current, &client))
    {
        return Err("The conversation connection closed during the model switch".into());
    }
    record_model_change(&app, &id, before["model"]["current"].as_str(), after["model"]["current"].as_str());
    Ok(())
}
#[tauri::command]
async fn prompt(app: tauri::AppHandle, id: String, text: String, attachments: Option<Vec<attachments::Attachment>>, submission_id: Option<String>, interrupt: Option<bool>, timeout_minutes: Option<u32>) -> Result<(), String> {
    let client = app
        .state::<AppState>()
        .clients
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or("Session is historical; start a fresh session")?;
    if !client.is_connected() { return Err("Provider disconnected; continue the conversation to reconnect".into()); }
    let timeout_minutes = timeout_minutes.unwrap_or(30);
    if !(1..=1440).contains(&timeout_minutes) {
        return Err("Response timeout must be between 1 and 1440 minutes".into());
    }
    let timeout = std::time::Duration::from_secs(u64::from(timeout_minutes) * 60);
    let files=attachments.unwrap_or_default();
    let caps=client.prompt_caps.lock().map_err(|e|e.to_string())?.clone();
    let blocks=attachments::prompt(&text,&files,&caps)?;
    let (_busy, dispatch) = client.begin_prompt(interrupt.unwrap_or(false)).await?;
    if !client.is_connected() { return Err("Provider disconnected; continue the conversation to reconnect".into()); }
    let prompt_data = if files.is_empty() {
        json!(text)
    } else {
        let names: Vec<_> = files.iter().map(|file| file.name.as_str()).collect();
        json!({"text":text,"attachmentNames":names})
    };
    let prompt_seq = record_event(&app, &id, "user", prompt_data)
        .ok_or("Could not record this prompt in history; your draft has been kept")?;
    // Only acknowledge after validation and successful history persistence.
    // The long-running prompt invocation itself resolves after the response.
    let remote = client.remote.lock().await.clone();
    let reply = client
        .request_prompt(json!({"sessionId":remote,"prompt":blocks}), dispatch, timeout, || {
            if let Some(submission_id) = submission_id {
                let _ = app.emit("prompt-accepted", json!({"id":id,"submissionId":submission_id}));
            }
        })
        .await;
    let (result, kiro_credits) = match reply {
        Ok(reply) => (reply.result, reply.kiro_credits),
        Err(error) => (Err(error), None),
    };
    // Closing/reconnecting may replace this process while a prompt unwinds.
    if !app
        .state::<AppState>()
        .clients
        .lock()
        .await
        .get(&id)
        .is_some_and(|current| Arc::ptr_eq(current, &client))
    {
        return result.map(|_| ());
    }
    if let Err(e) = &result {
        event(&app, &id, "error", json!({"message":e,"promptSeq":prompt_seq}));
    }
    let stop_reason = result.as_ref().ok().and_then(|reply| reply["stopReason"].as_str());
    let usage = result.as_ref().ok().and_then(acp::prompt_usage);
    event(&app, &id, "done", json!({"stopReason":stop_reason,"promptSeq":prompt_seq,"usage":usage,"kiroCredits":kiro_credits}));
    if result.is_ok() && stop_reason != Some("cancelled") {
        desktop_attention::notify_in_background(&app, "A response is complete.");
    }
    result.map(|_| ())
}
#[tauri::command]
async fn mcp_servers(app: tauri::AppHandle, id: String) -> Option<Value> {
    let client = app.state::<AppState>().clients.lock().await.get(&id).cloned()?;
    if !client.is_connected() { return None; }
    client.mcp_servers().await
}
#[tauri::command]
async fn kiro_account_usage(app: tauri::AppHandle, id: String) -> Result<Value, String> {
    let client = app.state::<AppState>().clients.lock().await.get(&id).cloned()
        .ok_or("Continue the conversation before checking Kiro account usage.")?;
    client.kiro_account_usage().await
}

#[tauri::command]
async fn compact_kiro(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let client = app.state::<AppState>().clients.lock().await.get(&id).cloned()
        .ok_or("Continue the conversation before compacting context")?;
    client.compact_kiro().await
}
#[tauri::command]
async fn permission(
    app: tauri::AppHandle,
    id: String,
    request: Value,
    option: Option<String>,
) -> Result<(), String> {
    let client = app
        .state::<AppState>()
        .clients
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or("Session closed")?;
    client.respond_permission(request, option).await.map(|_| ())
}
#[tauri::command]
async fn cancel(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let client = app
        .state::<AppState>()
        .clients
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or("Session closed")?;
    client.cancel_turn().await
}
#[tauri::command]
async fn close_session(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state
        .connecting
        .lock()
        .map_err(|e| e.to_string())?
        .contains(&id)
    {
        return Err("Wait for this conversation to reconnect before closing it".into());
    }
    let client = state.clients.lock().await.remove(&id);
    if let Some(client) = client {
        let was_connected = client.is_connected();
        client.shutdown();
        // Read-only tabs have no connection event. Live closure is retained for
        // lifecycle replay, but history ordering excludes session_closed.
        if was_connected {
            event(&app, &id, "session_closed", Value::Null);
        }
    }
    Ok(())
}
#[tauri::command]
fn history(app: tauri::AppHandle) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let db = state.db.lock().map_err(|e| e.to_string())?;
    storage::history(&db).map_err(|e| e.to_string())
}
#[tauri::command]
fn rename_session(app: tauri::AppHandle, id: String, title: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    let db = state.db.lock().map_err(|e| e.to_string())?;
    storage::rename(&db, &id, &title)
}
#[tauri::command]
fn set_session_tab_color(
    app: tauri::AppHandle,
    id: String,
    color: Option<String>,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    let db = state.db.lock().map_err(|e| e.to_string())?;
    storage::set_tab_color(&db, &id, color.as_deref())
}
#[tauri::command]
async fn delete_session(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    {
        let mut ids = state.connecting.lock().map_err(|e| e.to_string())?;
        if !ids.insert(id.clone()) {
            return Err("Wait for this conversation to finish reconnecting".into());
        }
    }
    let _reservation = Connecting {
        state: &state,
        id: id.clone(),
    };
    let mut clients = state.clients.lock().await;
    let client = clients.get(&id).cloned();
    let _idle = if let Some(client) = client.as_ref() {
        Some(
            client
                .turn
                .try_lock()
                .map_err(|_| "Stop the running response before deleting this conversation")?,
        )
    } else {
        None
    };
    state
        .deleted
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id.clone());
    let result = state
        .db
        .lock()
        .map_err(|e| e.to_string())
        .and_then(|mut db| storage::delete(&mut db, &id).map_err(|e| e.to_string()));
    if result.is_err() {
        state.deleted.lock().map_err(|e| e.to_string())?.remove(&id);
        return result;
    }
    if let Some(client) = clients.remove(&id) {
        client.shutdown();
    }
    Ok(())
}
#[tauri::command]
fn load_conversation_bookmarks(app: tauri::AppHandle, id: String, legacy: storage::Bookmarks) -> Result<storage::Bookmarks, String> {
    let db = app.state::<AppState>();
    let db = db.db.lock().map_err(|e| e.to_string())?;
    storage::load_bookmarks(&db, &id, legacy)
}

#[tauri::command]
fn migrate_conversation_bookmarks(app: tauri::AppHandle, legacy: std::collections::BTreeMap<String, storage::Bookmarks>) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    storage::migrate_bookmarks(&mut db, legacy)
}

#[tauri::command]
fn save_conversation_bookmarks(app: tauri::AppHandle, id: String, bookmarks: storage::Bookmarks) -> Result<(), String> {
    let db = app.state::<AppState>();
    let db = db.db.lock().map_err(|e| e.to_string())?;
    storage::save_bookmarks(&db, &id, &bookmarks)
}

#[tauri::command]
fn messages(app: tauri::AppHandle, id: String) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let db = state.db.lock().map_err(|e| e.to_string())?;
    storage::messages(&db, &id).map_err(|e| e.to_string())
}
#[cfg(target_os = "linux")]
fn guard_linux_launch(identifier: &str) -> Result<std::fs::File, String> {
    use gtk::{gio, glib::{self, variant::ToVariant}};
    let path = glib::user_runtime_dir().join(format!("{identifier}.launch.lock"));
    let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true)
        .open(&path).map_err(|e| format!("could not open launch lock {}: {e}", path.display()))?;
    lock.try_lock().map_err(|e| format!("could not acquire launch lock {}: {e}", path.display()))?;

    // Older builds do not take the lock, but may already own the GTK app ID.
    if let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) {
        let owner = bus.call_sync(
            Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", "org.freedesktop.DBus",
            "NameHasOwner", Some(&(identifier,).to_variant()), None,
            gio::DBusCallFlags::NONE, 1000, gio::Cancellable::NONE,
        );
        if owner.ok().and_then(|reply| reply.get::<(bool,)>()) == Some((true,)) {
            return Err("an instance already owns this GTK application ID".into());
        }
    }
    Ok(lock)
}

#[derive(Default)]
struct ResumeModelWarning {
    active: bool,
    text: String,
}

impl ResumeModelWarning {
    fn push(&mut self, text: &str, saved: &str) -> bool {
        if !self.active || self.text.len().saturating_add(text.len()) > 1024 {
            return false;
        }
        let candidate = format!("{}{text}", self.text);
        if resume_warning_matches(&candidate, saved, false) {
            self.text = candidate;
            true
        } else {
            false
        }
    }

    fn finish(&mut self, saved: Option<&str>, restored: bool) -> Option<String> {
        self.active = false;
        let text = std::mem::take(&mut self.text);
        if text.is_empty() || restored && saved.is_some_and(|saved| resume_warning_matches(&text, saved, true)) {
            None
        } else {
            Some(text)
        }
    }
}

fn resume_warning_matches(text: &str, saved: &str, complete: bool) -> bool {
    let prefix = format!("Warning: This session was recorded with model `{saved}` but is resuming with `");
    let suffix = format!(". Consider switching back to `{saved}` as it may affect Codex performance.");
    let text = text.trim();
    if !complete && prefix.starts_with(text) {
        return true;
    }
    let Some(rest) = text.strip_prefix(&prefix) else { return false };
    match rest.split_once('`') {
        Some((model, tail)) => !model.is_empty() && !model.contains(char::is_whitespace)
            && if complete { tail == suffix } else { suffix.starts_with(tail) },
        None => !complete && !rest.contains(char::is_whitespace),
    }
}

fn record_model_change(app: &tauri::AppHandle, id: &str, from: Option<&str>, to: Option<&str>) {
    if let (Some(from), Some(to)) = (from, to) {
        if from != to {
            event(app, id, "model_changed", json!({"from":from,"to":to}));
        }
    }
}

#[cfg(test)]
#[test]
fn recognizes_only_the_codex_resume_warning_for_the_saved_model() {
    let warning = "Warning: This session was recorded with model `gpt-6.2-sol` but is resuming with `gpt-6.3-astra`. Consider switching back to `gpt-6.2-sol` as it may affect Codex performance.\n\n";
    assert!(resume_warning_matches(warning, "gpt-6.2-sol", true));
    assert!(!resume_warning_matches(warning, "gpt-6.3-astra", true));
    assert!(!resume_warning_matches(&format!("{warning}Unrelated provider output"), "gpt-6.2-sol", true));
}

#[cfg(test)]
#[test]
fn split_resume_warning_is_suppressed_only_after_model_confirmation() {
    let model = "gpt-6.2-sol";
    let chunks = [
        "Warn",
        "ing: This session was recorded with model `gpt-6.2-sol` but is resuming with `gpt-6.",
        "3-astra`. Consider switching back ",
        "to `gpt-6.2-sol` as it may affect Codex performance.\n\n",
    ];
    for restored in [false, true] {
        let mut warning = ResumeModelWarning { active: true, ..Default::default() };
        for chunk in chunks {
            assert!(warning.push(chunk, model));
        }
        assert_eq!(warning.finish(Some(model), restored), (!restored).then(|| chunks.concat()));
        assert!(!warning.push(chunks[0], model));
    }
    let mut partial = ResumeModelWarning { active: true, ..Default::default() };
    assert!(partial.push(chunks[0], model));
    assert!(!partial.push(" unrelated text", model));
    assert_eq!(partial.finish(Some(model), true).as_deref(), Some(chunks[0]));
}

fn main() {
    let mut context = tauri::generate_context!();
    channel::configure(context.config_mut(), cfg!(debug_assertions));
    #[cfg(target_os = "linux")]
    let _launch_lock = match guard_linux_launch(&context.config().identifier) {
        Ok(lock) => lock,
        Err(error) => {
            eprintln!("Agentrance launch stopped (pid {}, app {}): {error}", std::process::id(), context.config().identifier);
            std::process::exit(1);
        }
    };
    #[cfg(debug_assertions)]
    context.set_default_window_icon(Some(tauri::include_image!("icons/dev/icon.png")));
    // GTK3's Wayland backend derives xdg_toplevel.app_id from the program
    // name, independently of GtkApplication's ID. Match desktop metadata
    // before Tauri initializes GTK or creates a window.
    #[cfg(target_os = "linux")]
    gtk::glib::set_prgname(Some(context.config().identifier.as_str()));
    #[cfg(target_os = "linux")]
    eprintln!("Agentrance starting (pid {}, app {})", std::process::id(), context.config().identifier);

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init());
    #[cfg(not(target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_notification::init());
    builder
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<AppState>().recovery_guard.load(std::sync::atomic::Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit("workspace-close-requested", ());
                }
            }
        })
        .setup(|app| {
            #[cfg(target_os = "linux")]
            desktop_attention::enable_notification_activation(app.handle());
            #[cfg(not(target_os = "linux"))]
            desktop_attention::enable_notification_activation(app.handle())?;
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let profile = backup::activate_profile(&dir).map_err(std::io::Error::other)?;
            let db = Connection::open(profile.join("history.sqlite3"))?;
            storage::initialize(&db)?;
            app.manage(AppState {
                profile,
                recovery_guard: Default::default(),
                clients: Default::default(),
                db: Mutex::new(db),
                connecting: Default::default(),
                deleted: Default::default(),
            });
            #[cfg(target_os = "linux")]
            if let Some(webview) = app.get_webview_window("main") {
                webview.with_webview(|webview| {
                    use webkit2gtk::{WebContextExt, WebViewExt};
                    if let Some(context) = webview.inner().context() {
                        let preferred = gtk::glib::language_names();
                        let languages: Vec<_> = preferred.iter().map(|name| name.as_str())
                            .filter(|name| *name != "C" && *name != "POSIX" && !name.contains(['.', '@']))
                            .collect();
                        context.set_spell_checking_enabled(true);
                        // Empty preferences let WebKit choose an installed dictionary.
                        context.set_spell_checking_languages(&languages);
                    }
                })?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            clipboard::copy_text,
            desktop_attention::set_pending_approval_badge,
            enable_workspace_recovery_guard,
            finish_app_exit,
            startup_directory,
            validate_project,
            project_brief::collect_project_brief,
            git_diff::git_diff_files,
            git_diff::resolve_git_review_baseline,
            git_diff::git_recent_review_commits,
            git_diff::git_diff_file,
            project_file::read_project_file,
            project_editor::open_project_in_editor,
            project_terminal::open_project_terminal,
            project_search::search_project_files,
            external_link::open_web_link,
            provider_sign_in::sign_in_to_kiro,
            project_file::working_file_available,
            project_browser::list_project_directory,
            history_search::search_conversations,
            app_channel,
            discover_providers,
            platform::inherited_environment_names,
            platform::inherited_environment_value,
            load_provider_settings,
            save_provider_settings,
            load_workspace,
            save_workspace,
            create_backup,
            stage_backup_restore,
            backup_profile_status,
            cancel_backup_restore,
            stage_previous_profile,
            new_session,
            provider_sessions::list_provider_sessions,
            provider_sessions::open_provider_session,
            resume_session,
            set_agent,
            set_model,
            prompt,
            compact_kiro,
            mcp_servers,
            connection_diagnostics::connection_diagnostics,
            connection_diagnostics::connection_environment,
            connection_diagnostics::failed_connection_diagnostics,
            kiro_account_usage,
            permission,
            cancel,
            history,
            messages,
            close_session,
            delete_session,
            rename_session,
            load_conversation_bookmarks,
            save_conversation_bookmarks,
            migrate_conversation_bookmarks,
            set_session_tab_color
        ])
        .build(context)
        .expect("Agentrance failed")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app.state::<AppState>();
                tauri::async_runtime::block_on(async {
                    for (_, client) in state.clients.lock().await.drain() {
                        client.shutdown();
                    }
                });
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if app.state::<AppState>().recovery_guard.load(std::sync::atomic::Ordering::SeqCst) {
                    api.prevent_exit();
                    let _ = app.emit("workspace-close-requested", ());
                }
            }
        });
}

#[cfg(test)]
mod acp_storage_test;
