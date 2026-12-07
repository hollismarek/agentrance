use crate::{platform, AppState, Provider};
use serde_json::{json, Value};
use std::{ffi::OsStr, path::Path, process::Command};
use tauri::Manager;

fn is_path(key: &OsStr) -> bool {
    if cfg!(windows) { key.eq_ignore_ascii_case("PATH") } else { key == "PATH" }
}

fn safe_arguments(command: &Command) -> Vec<&str> {
    command
        .get_args()
        .take(64)
        .map(|argument| match argument.to_str() {
            Some(
                value @ ("acp"
                | "--acp"
                | "--stdio"
                | "--agent-engine=v1"
                | "--agent-engine=v2"
                | "--agent-engine=v3"
                | "--process-per-session"
                | "--sandbox"
                | "--auth-method=cli"
                | "--auth-method=client"
                | "--disable-telemetry"),
            ) => value,
            _ => "[omitted]",
        })
        .collect()
}

pub(crate) fn launch(command: &Command, node_fallback: bool, path_extended: bool) -> Value {
    let path_override = command
        .get_envs()
        .find(|(key, _)| is_path(key))
        .and_then(|(_, value)| value);
    let inherited = std::env::var_os("PATH");
    let path = path_override.or(inherited.as_deref()).unwrap_or_default();
    let available = |names: &[&str]| {
        std::env::split_paths(path)
            .filter(|dir| dir.is_absolute())
            .any(|dir| names.iter().any(|name| platform::runnable(&dir.join(name))))
    };
    let (node, npx): (&[&str], &[&str]) = if cfg!(windows) {
        (&["node.exe"], &["npx.exe", "npx.cmd"])
    } else {
        (&["node"], &["npx"])
    };
    let source = if node_fallback {
        "Automatic Node fallback"
    } else if path_extended {
        "Provider PATH additions"
    } else if path_override.is_some() {
        "Provider override"
    } else {
        "Inherited from Agentrance"
    };
    json!({
        "platform": std::env::consts::OS,
        "architecture": std::env::consts::ARCH,
        "executable": Path::new(command.get_program()).to_string_lossy(),
        "directory": command.get_current_dir().map(Path::to_string_lossy),
        "arguments": safe_arguments(command),
        "pathSource": source,
        "nodeAvailable": available(node),
        "npxAvailable": available(npx),
    })
}

pub(crate) fn launch_environment(command: &Command) -> Value {
    let original_path = std::env::var_os("PATH");
    let mut effective_path = original_path.as_deref();
    let mut changes = Vec::new();
    for (name, value) in command.get_envs() {
        if is_path(name) {
            effective_path = value;
        } else if let Some(value) = value {
            let inherited = std::env::var_os(name);
            if inherited.as_deref() != Some(value) {
                changes.push(json!({
                    "name": name.to_string_lossy(),
                    "value": value.to_string_lossy(),
                    "kind": if inherited.is_some() { "modified" } else { "added" },
                }));
            }
        }
    }
    let added_directories = if effective_path != original_path.as_deref() {
        let original: std::collections::HashSet<_> = original_path.iter()
            .flat_map(std::env::split_paths).collect();
        effective_path.into_iter().flat_map(std::env::split_paths)
            .filter(|dir| !dir.as_os_str().is_empty() && !original.contains(dir))
            .map(|dir| dir.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    json!({
        "originalPath": original_path.as_deref().map(OsStr::to_string_lossy),
        "effectivePath": effective_path.map(OsStr::to_string_lossy),
        "addedPathDirectories": added_directories,
        "changes": changes,
    })
}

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
    json!({"app":build,"launch":client.launch_diagnostics,"mcp":mcp})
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
