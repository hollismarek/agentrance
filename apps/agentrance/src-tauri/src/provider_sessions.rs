use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::Mutex as AsyncMutex;

static IMPORT_LOCK: AsyncMutex<()> = AsyncMutex::const_new(());

use agentrance_acp::provider_sessions::{initialize, list_page, SessionPage};

#[tauri::command]
pub async fn list_provider_sessions(
    mut provider: Provider,
    cursor: Option<String>,
) -> Result<SessionPage, String> {
    provider.cwd = platform::project_directory(std::path::Path::new(&provider.cwd))?;
    let client = acp::Client::start_transport(&provider, Arc::new(|_, _| {})).await?;
    list_page(&client, &provider.cwd, cursor).await
}

#[derive(Serialize)]
pub struct OpenedSession {
    id: String,
    cwd: String,
}

#[tauri::command]
pub async fn open_provider_session(
    app: tauri::AppHandle,
    mut provider: Provider,
    remote_id: String,
    title: Option<String>,
) -> Result<OpenedSession, String> {
    if remote_id.trim().is_empty() {
        return Err("Choose a provider session first".into());
    }
    provider.cwd = platform::project_directory(std::path::Path::new(&provider.cwd))?;
    let _import = IMPORT_LOCK
        .try_lock()
        .map_err(|_| "Another provider session is opening")?;
    let state = app.state::<AppState>();
    let existing = {
        use rusqlite::OptionalExtension;
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.query_row(
            "SELECT id,cwd FROM sessions WHERE provider_id=?1 AND remote_id=?2 ORDER BY rowid LIMIT 1",
            params![provider.id,remote_id],
            |row| Ok(OpenedSession { id: row.get(0)?, cwd: row.get(1)? }),
        ).optional().map_err(|e| e.to_string())?
    };
    if let Some(existing) = existing {
        super::resume_session(app.clone(), existing.id.clone(), provider, None).await?;
        return Ok(existing);
    }

    let id = uuid::Uuid::new_v4().to_string();
    let publish = Arc::new(AtomicBool::new(false));
    let client = acp::Client::start_transport(&provider, {
        let (app, id, publish) = (app.clone(), id.clone(), publish.clone());
        Arc::new(move |kind, data| {
            if publish.load(Ordering::SeqCst) {
                event(&app, &id, kind, data);
            }
        })
    })
    .await?;
    let init = initialize(&client).await?;
    if init["agentCapabilities"]["loadSession"] != true {
        return Err(
            "This provider does not advertise ACP session loading with transcript replay.".into(),
        );
    }
    let transcript = client.import_session(&remote_id, &provider.cwd).await?;
    if !client.is_connected() {
        return Err("The provider disconnected while loading the session".into());
    }
    *client.prompt_caps.lock().map_err(|e| e.to_string())? =
        init["agentCapabilities"]["promptCapabilities"].clone();
    let selection = client.agent_snapshot()?;

    {
        let mut db = state.db.lock().map_err(|e| e.to_string())?;
        let transaction = db.transaction().map_err(|e| e.to_string())?;
        let title = title
            .map(|value| storage::one_line(&value, 180))
            .filter(|value| !value.is_empty());
        transaction.execute(
            "INSERT INTO sessions(id,provider,cwd,remote_id,provider_id,title) VALUES(?1,?2,?3,?4,?5,?6)",
            params![id,provider.name,provider.cwd,remote_id,provider.id,title],
        ).map_err(|e| e.to_string())?;
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        for (kind, data) in transcript {
            storage::append(&transaction, &id, kind, &data, at)
                .map_err(|e| e.to_string())?;
        }
        storage::append(&transaction, &id, "connection_started", &client.recorded_handshake(init), at)
            .map_err(|e| e.to_string())?;
        storage::append(&transaction, &id, "agent_state", &selection, at)
            .map_err(|e| e.to_string())?;
        storage::save_agent_preferences(
            &transaction,
            &id,
            &storage::AgentPreferences::from_snapshot(&selection),
        )
        .map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())?;
    }
    publish.store(true, Ordering::SeqCst);
    client.enable_live_selections();
    client.publish_slash_commands().await;
    if !client.is_connected() {
        event(&app, &id, "disconnected", Value::Null);
    }
    state.clients.lock().await.insert(id.clone(), client);
    Ok(OpenedSession {
        id,
        cwd: provider.cwd,
    })
}
