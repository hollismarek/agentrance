use crate::{platform, AppState, Provider};
use serde_json::{json, Value};
use std::path::Path;
#[cfg(test)]
use std::{ffi::OsStr, process::Command};
use tauri::Manager;

use agentrance_acp::diagnostics::launch;
#[cfg(test)]
use agentrance_acp::diagnostics::launch_environment;

fn app_build(app: &tauri::AppHandle) -> Value {
    json!({"version":app.package_info().version.to_string(),"channel":crate::app_channel()})
}

#[tauri::command]
pub fn failed_connection_diagnostics(app: tauri::AppHandle, provider: Provider) -> Value {
    let executable = platform::provider_executable(&provider).ok();
    let command = platform::provider_command(
        &provider,
        executable
            .as_deref()
            .unwrap_or_else(|| Path::new(&provider.executable)),
        executable.is_some(),
    );
    let mut launcher = match command {
        Ok((command, node_fallback)) => launch(&command, node_fallback, !provider.path_additions.is_empty()),
        Err(_) => json!({"pathSource":"Invalid provider PATH configuration"}),
    };
    launcher["executableResolved"] = json!(executable.is_some());
    json!({
        "app":app_build(&app),
        "provider":provider.name,
        "launcherSnapshot":"Launch settings checked at copy time",
        "launcher":launcher,
    })
}

#[tauri::command]
pub async fn connection_environment(
    app: tauri::AppHandle,
    id: String,
    connection_id: String,
) -> Option<Value> {
    let client = live_client(&app, &id, &connection_id).await?;
    Some(client.launch_environment.clone())
}

async fn live_client(app: &tauri::AppHandle, id: &str, connection_id: &str) -> Option<std::sync::Arc<crate::acp::Client>> {
    app.state::<AppState>().clients.lock().await.get(id).cloned()
        .filter(|client| client.is_connected() && client.connection_id() == connection_id)
}

#[tauri::command]
pub async fn connection_diagnostics(
    app: tauri::AppHandle,
    id: String,
    connection_id: Option<String>,
) -> Value {
    let build = app_build(&app);
    let Some(connection_id) = connection_id else {
        return json!({"app":build});
    };
    let Some(client) = live_client(&app, &id, &connection_id).await else {
        return json!({"app":build});
    };
    let mcp = client.mcp_servers().await.map(|report| {
        report.as_array().into_iter().flatten().map(|server| {
            json!({"name":server["name"],"status":server["status"],"toolCount":server["toolCount"]})
        }).collect::<Vec<_>>()
    });
    let memory = client.process_memory().await;
    json!({"app":build,"launch":client.launch_diagnostics,"mcp":mcp,"providerMemory":memory})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_omit_unrecognized_arguments_and_environment_values() {
        let mut command = Command::new("/example/agy");
        command.args([
            "acp",
            "--process-per-session",
            "--api-key=secret",
            "--header",
            "Bearer hidden",
        ]);
        command
            .current_dir("/example/project")
            .env("PATH", "/private/path")
            .env("TOKEN", "also hidden");
        let report = launch(&command, false, false);
        assert_eq!(
            report["arguments"],
            json!([
                "acp",
                "--process-per-session",
                "[omitted]",
                "[omitted]",
                "[omitted]"
            ])
        );
        assert_eq!(report["pathSource"], "Provider override");
        let text = report.to_string();
        for secret in ["secret", "Bearer", "hidden", "/private/path"] {
            assert!(!text.contains(secret));
        }

        let environment = launch_environment(&command);
        assert_eq!(
            environment["originalPath"],
            json!(std::env::var_os("PATH").as_deref().map(OsStr::to_string_lossy))
        );
        assert_eq!(environment["effectivePath"], "/private/path");
        assert_eq!(environment["changes"].as_array().unwrap().len(), 1);
        assert_eq!(environment["changes"][0]["name"], "TOKEN");
        assert_eq!(environment["changes"][0]["value"], "also hidden");
    }
}
