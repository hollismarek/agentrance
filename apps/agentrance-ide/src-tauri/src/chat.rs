use crate::project::OpenProject;
use agentrance_acp::{
    acp::{Client, EventSink},
    discovery, provider_sessions, settings, Provider,
};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager, State};

#[derive(Default)]
pub struct Chat(Mutex<Option<(String, Arc<Client>)>>);

impl Chat {
    fn client(&self, id: &str) -> Result<Arc<Client>, String> {
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .as_ref()
            .filter(|(current, _)| current == id)
            .map(|(_, client)| client.clone())
            .ok_or_else(|| "This chat is closed.".into())
    }

    pub fn close(&self, id: Option<&str>) {
        if let Ok(mut active) = self.0.lock() {
            if active
                .as_ref()
                .is_some_and(|(current, _)| id.is_none() || id == Some(current))
            {
                if let Some((_, client)) = active.take() {
                    client.shutdown();
                }
            }
        }
    }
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
    events: Channel<Value>,
) -> Result<(), String> {
    let cwd = project.root()?;
    let raw =
        settings::load(&settings_dir(&app)?)?.ok_or("Configure a provider in Settings first.")?;
    connect_chat(
        &chat,
        id,
        &raw,
        &provider_id,
        &cwd,
        Arc::new(move |kind, data| {
            if matches!(
                kind,
                "delta"
                    | "permission"
                    | "permission_resolved"
                    | "permissions_cleared"
                    | "disconnected"
            ) {
                let _ = events.send(json!({"kind":kind, "data":data}));
            }
        }),
    )
    .await
}

async fn connect_chat(
    chat: &Chat,
    id: String,
    raw: &str,
    provider_id: &str,
    cwd: &str,
    emit: EventSink,
) -> Result<(), String> {
    let mut provider = serde_json::from_str::<Vec<Provider>>(raw)
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|provider| provider.id == provider_id)
        .ok_or("Provider is no longer configured.")?;
    provider.cwd = agentrance_project::project_directory(std::path::Path::new(cwd))?;
    let client = Client::start_transport(&provider, emit).await?;
    {
        let mut active = chat.0.lock().map_err(|error| error.to_string())?;
        if active.is_some() {
            return Err("Close the current chat before starting another.".into());
        }
        *active = Some((id.clone(), client.clone()));
    }
    let result = async {
        let init = provider_sessions::initialize(&client).await?;
        *client
            .prompt_caps
            .lock()
            .map_err(|error| error.to_string())? =
            init["agentCapabilities"]["promptCapabilities"].clone();
        let reply = client
            .request("session/new", json!({"cwd":provider.cwd,"mcpServers":[]}))
            .await?;
        *client.remote.lock().await = reply["sessionId"]
            .as_str()
            .filter(|value| !value.is_empty())
            .ok_or("Provider did not return a session ID.")?
            .to_owned();
        chat.client(&id)?;
        Ok(())
    }
    .await;
    if result.is_err() {
        chat.close(Some(&id));
    }
    result
}

#[tauri::command]
pub async fn prompt_chat(
    chat: State<'_, Chat>,
    id: String,
    text: String,
    timeout_minutes: u32,
) -> Result<(), String> {
    send_prompt(&chat, &id, &text, timeout_minutes).await
}

async fn send_prompt(
    chat: &Chat,
    id: &str,
    text: &str,
    timeout_minutes: u32,
) -> Result<(), String> {
    let client = chat.client(id)?;
    let remote = client.remote.lock().await.clone();
    if remote.is_empty() {
        return Err("The chat is still connecting.".into());
    }
    let (_busy, dispatch) = client.begin_prompt(false).await?;
    client
        .request_prompt(
            json!({"sessionId":remote,"prompt":[{"type":"text","text":text}]}),
            dispatch,
            Duration::from_secs(u64::from(timeout_minutes.clamp(1, 1440)) * 60),
            || {},
        )
        .await?
        .result
        .map(|_| ())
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
pub fn close_chat(chat: State<'_, Chat>, id: String) {
    chat.close(Some(&id));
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
        result={"protocolVersion":1,"agentCapabilities":{}}
    elif method=="session/new":
        assert params["cwd"]==sys.argv[1] and os.path.samefile(os.getcwd(),sys.argv[1])
        result={"sessionId":"example"}
    else:
        assert method=="session/prompt" and params["sessionId"]=="example"
        prompt=params["prompt"][0]["text"]
        send({"id":"approval","method":"session/request_permission","params":{
            "sessionId":"example","toolCall":{"toolCallId":"tool","title":"Read source"},
            "options":[{"optionId":"once","name":"Allow once","kind":"allow_once"}]}})
        decision=json.loads(sys.stdin.readline())
        if prompt=="hello":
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
            let (sent, ()) = tokio::join!(send_prompt(&chat, "chat", "hello", 1), answer);
            sent.unwrap();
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
            let (sent, ()) = tokio::join!(send_prompt(&chat, "chat", "stop", 1), cancel);
            sent.unwrap();
        })
        .await
        .expect("Fake provider did not finish");
        chat.close(Some("chat"));
        assert!(chat.client("chat").is_err());
    }
}
