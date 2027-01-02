use crate::{
    chat_history::{ChatHistory, SavedChat},
    project::OpenProject,
};
use agentrance_acp::attachments::{self, Attachment};
use agentrance_acp::{
    acp::{Client, EventSink},
    discovery, provider_sessions, settings, AgentPreferences, Provider,
};
use serde_json::{json, Value};
use std::{
    collections::{hash_map::Entry, HashMap},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicI64, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

type ChatAttempt = Arc<OnceLock<Arc<Client>>>;

#[derive(Default)]
pub struct Chat(Mutex<HashMap<String, ChatAttempt>>);

impl Chat {
    fn client(&self, id: &str) -> Result<Arc<Client>, String> {
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .get(id)
            .and_then(|entry| entry.get())
            .cloned()
            .ok_or_else(|| "This chat is closed.".into())
    }

    pub fn close(&self, id: Option<&str>) -> Vec<String> {
        let clients: Vec<_> = match self.0.lock() {
            Ok(mut active) => match id {
                Some(id) => active.remove_entry(id).into_iter().collect(),
                None => active.drain().collect(),
            },
            Err(_) => return Vec::new(),
        };
        for (_, attempt) in &clients {
            if let Some(client) = attempt.get() {
                client.shutdown();
            }
        }
        clients.into_iter().map(|(id, _)| id).collect()
    }

    fn close_attempt(&self, id: &str, attempt: &ChatAttempt) {
        let removed = self.0.lock().ok().and_then(|mut active| {
            if active
                .get(id)
                .is_some_and(|current| Arc::ptr_eq(current, attempt))
            {
                active.remove(id)
            } else {
                None
            }
        });
        if let Some(client) = removed.as_ref().and_then(|entry| entry.get()) {
            client.shutdown();
        }
    }
}

#[tauri::command]
pub async fn confirm_chat_close(
    app: AppHandle,
    exiting: Option<bool>,
    reconnecting: Option<bool>,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (message, title, accept, cancel) = if reconnecting.unwrap_or(false) {
            (
                "This ends the previous agent response and cancels pending approvals. Saved conversation history is preserved.",
                "Stop previous response and reconnect?",
                "Stop and Reconnect",
                "Keep Waiting",
            )
        } else if exiting.unwrap_or(false) {
            (
                "Closing Agentrance IDE discards unsent chat drafts and ends active responses. Open tab settings are saved with the project. Saved messages remain in History.",
                "Close Agentrance IDE?",
                "Close IDE",
                "Keep Open",
            )
        } else {
            (
                "Ending this chat closes its connection, discards any unsent draft, settings for an unstarted chat, and pending approvals, and stops its active response. Messages already saved remain in History.",
                "End chat?",
                "End Chat",
                "Keep Chat",
            )
        };
        app.dialog()
            .message(message)
            .title(title)
            .buttons(MessageDialogButtons::OkCancelCustom(accept.into(), cancel.into()))
            .blocking_show()
    })
    .await
    .map_err(|error| error.to_string())
}

fn settings_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn load_ide_providers(app: AppHandle) -> Result<Option<String>, String> {
    settings::load(&settings_dir(&app)?)
}

#[tauri::command]
pub fn save_ide_providers(app: AppHandle, raw: String) -> Result<(), String> {
    settings::save(&settings_dir(&app)?, &raw)
}

#[tauri::command]
pub async fn discover_ide_providers(app: AppHandle) -> Result<Vec<Provider>, String> {
    let home = app.path().home_dir().map_err(|error| error.to_string())?;
    static SCAN: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let permit = SCAN
        .try_acquire()
        .map_err(|_| "Provider detection is already running.")?;
    let worker = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        discovery::discover(&home)
    });
    tokio::time::timeout(Duration::from_secs(3), worker)
        .await
        .map_err(|_| "Provider detection timed out.")?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn open_chat(
    app: AppHandle,
    project: State<'_, OpenProject>,
    chat: State<'_, Chat>,
    id: String,
    provider_id: String,
    expected_project: String,
    events: Channel<Value>,
    resume: Option<bool>,
) -> Result<Value, String> {
    let cwd = project.root()?;
    if cwd != expected_project {
        return Err("The selected project changed. Start the chat again.".into());
    }
    let raw =
        settings::load(&settings_dir(&app)?)?.ok_or("Configure a provider in Settings first.")?;
    let saved = if resume.unwrap_or(false) {
        let saved = app.state::<ChatHistory>().chat(&id)?;
        if saved.project != cwd || saved.provider_id != provider_id {
            return Err("Select this chat’s original project and provider to continue.".into());
        }
        Some(saved)
    } else {
        None
    };
    let preferences = if saved.is_some() {
        app.state::<ChatHistory>().preferences(&id)?
    } else {
        AgentPreferences::default()
    };
    let recording = Arc::new(AtomicBool::new(false));
    let emit_recording = recording.clone();
    let emit_app = app.clone();
    let emit_id = id.clone();
    let attempt = connect_chat(
        &chat,
        id.clone(),
        &raw,
        &provider_id,
        &cwd,
        saved.as_ref().map(|saved| saved.remote.as_str()),
        Arc::new(move |kind, data| {
            if kind == "delta" {
                if !emit_recording.load(Ordering::Acquire) {
                    return;
                }
                if let Some(text) = data.as_str() {
                    if let Err(error) =
                        emit_app
                            .state::<ChatHistory>()
                            .append(&emit_id, "assistant", text)
                    {
                        let _ = events.send(json!({"kind":"history_error", "data":error}));
                    }
                }
            }
            if matches!(kind, "agent_state" | "agent_state_live") {
                if emit_recording.load(Ordering::Acquire) {
                    if kind == "agent_state_live" {
                        let preferences = AgentPreferences::from_snapshot(&data);
                        if let Err(error) = emit_app
                            .state::<ChatHistory>()
                            .save_preferences(&emit_id, &preferences)
                        {
                            let _ = events.send(json!({"kind":"selection_error", "data":error}));
                        }
                    }
                    let _ = events.send(json!({"kind":"agent_state", "data":data}));
                }
                return;
            }
            if matches!(
                kind,
                "delta"
                    | "permission"
                    | "permission_resolved"
                    | "permissions_cleared"
                    | "disconnected"
            ) {
                let _ = events.send(json!({"kind":kind, "data":data}));
                if kind == "permission" {
                    agentrance_desktop::notify_in_background(
                        &emit_app,
                        "Agentrance IDE",
                        "A chat is waiting for your approval.",
                        Some(emit_id.clone()),
                    );
                }
            }
        }),
    )
    .await?;
    let result = async {
        let client = attempt.get().ok_or("This chat is closed.")?;
        let warnings = if saved.is_none() {
            let remote = client.remote.lock().await.clone();
            let name = configured_provider(&raw, &provider_id)?.name;
            let active = chat.0.lock().map_err(|error| error.to_string())?;
            if !active
                .get(&id)
                .is_some_and(|current| Arc::ptr_eq(current, &attempt))
            {
                return Err("This chat is closed.".into());
            }
            app.state::<ChatHistory>().create(&SavedChat {
                id: id.clone(),
                provider_id,
                name,
                project: cwd,
                remote,
            })?;
            Vec::new()
        } else {
            client.restore_preferences(&preferences).await
        };
        if !client.is_connected()
            || !chat
                .client(&id)
                .is_ok_and(|current| Arc::ptr_eq(&current, client))
        {
            return Err("The provider connection closed while opening this chat.".into());
        }
        recording.store(true, Ordering::Release);
        client.enable_live_selections();
        Ok(json!({"state": client.agent_snapshot()?, "warnings": warnings}))
    }
    .await;
    if result.is_err() {
        chat.close_attempt(&id, &attempt);
    }
    result
}

fn configured_provider(raw: &str, provider_id: &str) -> Result<Provider, String> {
    serde_json::from_str::<Vec<Provider>>(raw)
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|provider| provider.id == provider_id)
        .ok_or_else(|| "Provider is no longer configured.".into())
}

async fn connect_chat(
    chat: &Chat,
    id: String,
    raw: &str,
    provider_id: &str,
    cwd: &str,
    remote: Option<&str>,
    emit: EventSink,
) -> Result<ChatAttempt, String> {
    let mut provider = configured_provider(raw, provider_id)?;
    provider.cwd = agentrance_project::project_directory(std::path::Path::new(cwd))?;
    let attempt = Arc::new(OnceLock::new());
    {
        let mut active = chat.0.lock().map_err(|error| error.to_string())?;
        match active.entry(id.clone()) {
            Entry::Vacant(entry) => {
                entry.insert(attempt.clone());
            }
            Entry::Occupied(mut entry)
                if entry
                    .get()
                    .get()
                    .is_some_and(|client| !client.is_connected()) =>
            {
                entry.insert(attempt.clone());
            }
            Entry::Occupied(mut entry) if remote.is_some() => {
                // A reloaded webview can restore History while the old event
                // channel's provider is still alive. Continue needs a new channel.
                let previous = entry
                    .get()
                    .get()
                    .cloned()
                    .ok_or("This chat is already connecting.")?;
                let _idle = previous.turn.try_lock()
                    .map_err(|_| "This chat still has an active response. Wait for it to finish, then try Continue again.")?;
                let initialized = previous
                    .remote
                    .try_lock()
                    .is_ok_and(|remote| !remote.is_empty());
                if !initialized {
                    return Err("This chat is already connecting.".into());
                }
                previous.shutdown();
                entry.insert(attempt.clone());
            }
            Entry::Occupied(_) => return Err("This chat is already open.".into()),
        }
    }
    let result = async {
        let client = Client::start_transport(&provider, emit).await?;
        {
            let active = chat.0.lock().map_err(|error| error.to_string())?;
            if !active
                .get(&id)
                .is_some_and(|entry| Arc::ptr_eq(entry, &attempt))
            {
                client.shutdown();
                return Err("This chat is closed.".into());
            }
            let _ = attempt.set(client.clone());
        }
        let init = provider_sessions::initialize(&client).await?;
        *client
            .prompt_caps
            .lock()
            .map_err(|error| error.to_string())? =
            init["agentCapabilities"]["promptCapabilities"].clone();
        if let Some(remote) = remote {
            client.restore(&init, remote, &provider.cwd).await?;
        } else {
            let reply = client
                .request("session/new", json!({"cwd":provider.cwd,"mcpServers":[]}))
                .await?;
            *client.remote.lock().await = reply["sessionId"]
                .as_str()
                .filter(|value| !value.is_empty())
                .ok_or("Provider did not return a session ID.")?
                .to_owned();
        }
        if !chat
            .client(&id)
            .is_ok_and(|current| Arc::ptr_eq(&current, &client))
        {
            return Err("This chat is closed.".into());
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        chat.close_attempt(&id, &attempt);
    }
    result.map(|()| attempt)
}

#[tauri::command]
pub async fn chat_process_memory(
    chat: State<'_, Chat>,
    id: String,
) -> Result<Option<Value>, String> {
    Ok(chat.client(&id)?.process_memory().await)
}

#[tauri::command]
pub async fn set_chat_selection(
    chat: State<'_, Chat>,
    id: String,
    choice: String,
    model: bool,
) -> Result<(), String> {
    let client = chat.client(&id)?;
    let (state, key) = if model {
        (client.set_model(&choice).await?, "model")
    } else {
        (client.set_agent(&choice).await?, "selection")
    };
    if state[key]["current"].as_str() != Some(&choice) {
        return Err("The provider did not confirm that selection.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn prompt_chat(
    app: AppHandle,
    history: State<'_, ChatHistory>,
    chat: State<'_, Chat>,
    id: String,
    text: String,
    attachments: Option<Vec<Attachment>>,
    timeout_minutes: u32,
    saved: Channel<i64>,
) -> Result<Value, Value> {
    let result = send_prompt(
        &chat,
        &id,
        &text,
        &attachments.unwrap_or_default(),
        timeout_minutes,
        Some(&history),
        Some(saved),
    )
    .await;
    if result
        .as_ref()
        .is_ok_and(|reply| reply["stopReason"] == "end_turn")
    {
        agentrance_desktop::notify_in_background(
            &app,
            "Agentrance IDE",
            "A chat response is complete.",
            Some(id),
        );
    }
    result
}

async fn send_prompt(
    chat: &Chat,
    id: &str,
    text: &str,
    files: &[Attachment],
    timeout_minutes: u32,
    history: Option<&ChatHistory>,
    saved: Option<Channel<i64>>,
) -> Result<Value, Value> {
    let mut dispatched = false;
    let event = AtomicI64::new(0);
    let result = dispatch_prompt(
        chat,
        id,
        text,
        files,
        timeout_minutes,
        || {
            if let Some(history) = history {
                let mut transcript = text.to_owned();
                for file in files {
                    if !transcript.is_empty() {
                        transcript.push('\n');
                    }
                    transcript.push_str("Attachment: ");
                    transcript.push_str(&file.name);
                }
                event.store(history.append(id, "user", &transcript)?, Ordering::Relaxed);
            }
            Ok(())
        },
        || {
            dispatched = true;
            if let (Some(channel), number @ 1..) = (&saved, event.load(Ordering::Relaxed)) {
                let _ = channel.send(number);
            }
        },
    )
    .await;
    let number = event.into_inner();
    let event = (number != 0).then_some(number);
    if let Err(mut message) = result {
        if let Some((history, number)) = history.zip(event).filter(|_| !dispatched) {
            if let Err(error) = history.remove_event(number) {
                message.push_str(&format!(
                    " Could not remove the unsent message from history: {error}"
                ));
            } else if chat.client(id).is_err() {
                let _ = history.discard_empty(id);
            }
        }
        return Err(
            json!({"message": message, "dispatched": dispatched, "eventId": if dispatched { event } else { None }}),
        );
    }
    Ok(json!({
        "eventId": event,
        "stopReason": result.ok().and_then(|reply| reply["stopReason"].as_str().map(str::to_owned)),
    }))
}

async fn dispatch_prompt(
    chat: &Chat,
    id: &str,
    text: &str,
    files: &[Attachment],
    timeout_minutes: u32,
    before_write: impl FnOnce() -> Result<(), String>,
    on_written: impl FnOnce(),
) -> Result<Value, String> {
    let client = chat.client(id)?;
    let remote = client.remote.lock().await.clone();
    if remote.is_empty() {
        return Err("The chat is still connecting.".into());
    }
    let caps = client
        .prompt_caps
        .lock()
        .map_err(|error| error.to_string())?
        .clone();
    let blocks = attachments::prompt(text, files, &caps)?;
    let (_busy, dispatch) = client.begin_prompt(false).await?;
    before_write()?;
    client
        .request_prompt(
            json!({"sessionId":remote,"prompt":blocks}),
            dispatch,
            Duration::from_secs(u64::from(timeout_minutes.clamp(1, 1440)) * 60),
            on_written,
        )
        .await?
        .result
}

#[tauri::command]
pub async fn cancel_chat(chat: State<'_, Chat>, id: String) -> Result<(), String> {
    chat.client(&id)?.cancel_turn().await
}

#[tauri::command]
pub async fn decide_chat_permission(
    chat: State<'_, Chat>,
    id: String,
    request: Value,
    option: Option<String>,
) -> Result<(), String> {
    chat.client(&id)?
        .respond_permission(request, option)
        .await
        .map(|_| ())
}

#[tauri::command]
pub fn close_chat(chat: State<'_, Chat>, history: State<'_, ChatHistory>, id: String) {
    for closed in chat.close(Some(&id)) {
        if let Err(error) = history.discard_empty(&closed) {
            eprintln!("Could not clean up empty chat history: {error}");
        }
    }
}

#[tauri::command]
pub fn open_chat_link(href: String) -> Result<(), String> {
    let url = url::Url::parse(&href).map_err(|error| error.to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only web links can open in the browser.".into());
    }
    open::that_detached(url.as_str()).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[tokio::test]
    async fn project_chat_streams_and_waits_for_a_permission_decision() {
        let python = std::env::var("AGENTRANCE_TEST_PYTHON")
            .ok()
            .or_else(|| {
                ["python3", "python"]
                    .into_iter()
                    .find(|program| {
                        Command::new(program)
                            .arg("--version")
                            .output()
                            .is_ok_and(|output| output.status.success())
                    })
                    .map(str::to_owned)
            })
            .expect("Install Python 3 or set AGENTRANCE_TEST_PYTHON");
        let project = tempfile::tempdir().unwrap();
        let cwd = agentrance_project::project_directory(project.path()).unwrap();
        let script = r#"
import json, os, sys
def send(message):
    print(json.dumps({"jsonrpc":"2.0", **message}), flush=True)
for line in sys.stdin:
    request=json.loads(line)
    method=request["method"]
    params=request["params"]
    if method=="initialize":
        result={"protocolVersion":1,"agentCapabilities":{"loadSession":True,"promptCapabilities":{"image":True}}}
    elif method=="session/new":
        assert params["cwd"]==sys.argv[1] and os.path.samefile(os.getcwd(),sys.argv[1])
        result={"sessionId":"example"}
    elif method=="session/load":
        assert params["sessionId"]=="example" and params["cwd"]==sys.argv[1]
        send({"method":"session/update","params":{"sessionId":"example","update":{
            "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Old answer"}}}})
        result={}
    else:
        assert method=="session/prompt" and params["sessionId"]=="example"
        prompt=params["prompt"][0]["text"]
        if prompt=="reject":
            send({"id":request["id"],"error":{"code":-32603,"message":"Provider rejected prompt"}})
            continue
        send({"id":"approval","method":"session/request_permission","params":{
            "sessionId":"example","toolCall":{"toolCallId":"tool","title":"Read source"},
            "options":[{"optionId":"once","name":"Allow once","kind":"allow_once"}]}})
        decision=json.loads(sys.stdin.readline())
        if prompt=="hello":
            assert params["prompt"][1]["text"]=="Attached file: notes.txt\nhello"
            assert params["prompt"][3]=={"type":"image","mimeType":"image/png","data":"AQID"}
            assert decision["id"]=="approval" and decision["result"]["outcome"]["optionId"]=="once"
            send({"method":"session/update","params":{"sessionId":"example","update":{
                "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"**Done**"}}}})
            result={"stopReason":"end_turn"}
        else:
            assert prompt=="stop" and decision["method"]=="session/cancel"
            result={"stopReason":"cancelled"}
    send({"id":request["id"],"result":result})
"#;
        let raw = json!([{"id":"mock","name":"Mock","executable":python,
            "args":["-u","-c",script,cwd],"env":{},"cwd":"intentionally ignored"}])
        .to_string();
        let chat = Chat::default();
        let (send, mut events) = tokio::sync::mpsc::unbounded_channel();
        tokio::time::timeout(Duration::from_secs(10), async {
            connect_chat(
                &chat,
                "chat".into(),
                &raw,
                "mock",
                &cwd,
                None,
                Arc::new(move |kind, data| {
                    if matches!(
                        kind,
                        "delta" | "permission" | "permission_resolved" | "permissions_cleared"
                    ) {
                        let _ = send.send((kind.to_owned(), data));
                    }
                }),
            )
            .await
            .unwrap();
            connect_chat(
                &chat,
                "review".into(),
                &raw,
                "mock",
                &cwd,
                None,
                Arc::new(|_, _| {}),
            )
            .await
            .unwrap();
            assert!(!Arc::ptr_eq(
                &chat.client("chat").unwrap(),
                &chat.client("review").unwrap()
            ));
            let silent = json!([{"id":"mock","name":"Mock","executable":python,
                "args":["-u","-c","import sys; sys.stdin.read()"],"env":{},"cwd":cwd}])
            .to_string();
            let close_connecting = async {
                while chat.client("silent").is_err() {
                    tokio::task::yield_now().await;
                }
                assert_eq!(chat.close(Some("silent")), ["silent"]);
            };
            let (cancelled, ()) = tokio::join!(
                connect_chat(
                    &chat,
                    "silent".into(),
                    &silent,
                    "mock",
                    &cwd,
                    None,
                    Arc::new(|_, _| {})
                ),
                close_connecting,
            );
            assert!(cancelled.is_err());
            assert!(chat.client("silent").is_err());
            let pdf = Attachment {
                name: "report.pdf".into(),
                mime_type: "application/pdf".into(),
                data: "JVBERg==".into(),
            };
            let rejected = send_prompt(&chat, "chat", "reject", &[pdf], 1, None, None)
                .await
                .unwrap_err();
            assert_eq!(rejected["dispatched"], false);
            assert!(rejected["message"]
                .as_str()
                .unwrap()
                .contains("binary file attachments"));
            let files = [
                Attachment {
                    name: "notes.txt".into(),
                    mime_type: "text/plain".into(),
                    data: "aGVsbG8=".into(),
                },
                Attachment {
                    name: "image.png".into(),
                    mime_type: "image/png".into(),
                    data: "AQID".into(),
                },
            ];
            let answer = async {
                let (kind, data) = events.recv().await.unwrap();
                assert_eq!(kind, "permission");
                chat.client("chat")
                    .unwrap()
                    .respond_permission(data["request"].clone(), Some("once".into()))
                    .await
                    .unwrap();
                let (kind, decision) = events.recv().await.unwrap();
                assert_eq!(kind, "permission_resolved");
                assert_eq!(decision["request"], data["request"]);
                assert_eq!(
                    events.recv().await.unwrap(),
                    ("delta".into(), json!("**Done**"))
                );
            };
            let (sent, ()) = tokio::join!(
                send_prompt(&chat, "chat", "hello", &files, 1, None, None),
                answer
            );
            assert_eq!(sent.unwrap()["stopReason"], "end_turn");
            let cancel = async {
                let (kind, data) = events.recv().await.unwrap();
                assert_eq!(kind, "permission");
                let client = chat.client("chat").unwrap();
                client.cancel_turn().await.unwrap();
                assert_eq!(
                    events.recv().await.unwrap(),
                    ("permissions_cleared".into(), Value::Null)
                );
                assert!(client
                    .respond_permission(data["request"].clone(), Some("once".into()))
                    .await
                    .is_err());
            };
            let (sent, ()) = tokio::join!(
                send_prompt(&chat, "chat", "stop", &[], 1, None, None),
                cancel
            );
            assert_eq!(sent.unwrap()["stopReason"], "cancelled");
            let failed = send_prompt(&chat, "chat", "reject", &[], 1, None, None)
                .await
                .unwrap_err();
            assert_eq!(failed["dispatched"], true);
            assert!(failed["message"]
                .as_str()
                .unwrap()
                .contains("Provider rejected prompt"));
        })
        .await
        .expect("Fake provider did not finish");
        let previous = chat.client("chat").unwrap();
        assert!(previous.is_connected());
        {
            let _active_turn = previous.turn.lock().await;
            let blocked = connect_chat(
                &chat,
                "chat".into(),
                &raw,
                "mock",
                &cwd,
                Some("example"),
                Arc::new(|_, _| {}),
            )
            .await
            .err()
            .unwrap();
            assert!(blocked.contains("active response"));
            assert!(previous.is_connected());
        }
        let (replay, mut replay_events) = tokio::sync::mpsc::unbounded_channel();
        connect_chat(
            &chat,
            "chat".into(),
            &raw,
            "mock",
            &cwd,
            Some("example"),
            Arc::new(move |kind, data| {
                if kind == "delta" {
                    let _ = replay.send(data);
                }
            }),
        )
        .await
        .unwrap();
        assert!(!previous.is_connected());
        assert_eq!(*chat.client("chat").unwrap().remote.lock().await, "example");
        assert!(replay_events.try_recv().is_err());
        chat.close(Some("chat"));
        let fresh_host = Chat::default();
        connect_chat(
            &fresh_host,
            "chat".into(),
            &raw,
            "mock",
            &cwd,
            Some("example"),
            Arc::new(|_, _| {}),
        )
        .await
        .unwrap();
        assert!(fresh_host.client("chat").unwrap().is_connected());
        fresh_host.close(None);
        let review = chat.client("review").unwrap();
        assert!(review.is_connected());
        let failed = send_prompt(&chat, "review", "reject", &[], 1, None, None)
            .await
            .unwrap_err();
        assert_eq!(failed["dispatched"], true);
        chat.close(None);
        assert!(chat.client("review").is_err());
        assert!(!review.is_connected());
        let failed = send_prompt(&chat, "chat", "try again", &[], 1, None, None)
            .await
            .unwrap_err();
        assert_eq!(failed["dispatched"], false);
    }
}
