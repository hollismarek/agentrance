use crate::{acp, one_line, platform};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;

pub async fn initialize(client: &acp::Client) -> Result<Value, String> {
    let init = client.initialize().await?;
    if init["protocolVersion"] != 1 {
        return Err("Provider did not negotiate ACP v1".into());
    }
    if !init["authMethods"]
        .as_array()
        .is_none_or(|methods| methods.is_empty())
        && !init["agentCapabilities"].is_object()
    {
        return Err("Sign in with the provider CLI, then try opening a session again.".into());
    }
    Ok(init)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedSession {
    pub session_id: String,
    title: Option<String>,
    updated_at: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPage {
    pub sessions: Vec<ListedSession>,
    pub next_cursor: Option<String>,
}

pub async fn list_page(
    client: &acp::Client,
    cwd: &str,
    cursor: Option<String>,
) -> Result<SessionPage, String> {
    let init = initialize(client).await?;
    if !init["agentCapabilities"]["sessionCapabilities"]["list"].is_object() {
        return Err("This provider does not advertise ACP session listing. Check that it is signed in and supports session discovery.".into());
    }
    if init["agentCapabilities"]["loadSession"] != true {
        return Err(
            "This provider does not advertise ACP session loading with transcript replay.".into(),
        );
    }
    let mut params = json!({"cwd":cwd});
    if let Some(cursor) = cursor {
        params["cursor"] = json!(cursor);
    }
    let result = client.request("session/list", params).await?;
    let sessions = result["sessions"]
        .as_array()
        .ok_or("Provider returned an invalid session list")?;
    let mut seen = HashSet::new();
    let sessions = sessions
        .iter()
        .filter_map(|session| {
            let id = session["sessionId"].as_str()?;
            let project = session["cwd"].as_str()?;
            if id.is_empty() {
                return None;
            }
            if project != cwd
                && platform::project_directory(std::path::Path::new(project)).as_deref() != Ok(cwd)
            {
                return None;
            }
            if !seen.insert(id) {
                return None;
            }
            Some(ListedSession {
                session_id: id.to_owned(),
                title: session["title"]
                    .as_str()
                    .map(|title| one_line(title, 180)),
                updated_at: session["updatedAt"].as_str().map(str::to_owned),
            })
        })
        .collect();
    Ok(SessionPage {
        sessions,
        next_cursor: result["nextCursor"]
            .as_str()
            .filter(|cursor| !cursor.is_empty())
            .map(str::to_owned),
    })
}
