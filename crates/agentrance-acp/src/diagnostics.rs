use crate::platform;
use serde_json::{json, Value};
use std::{ffi::OsStr, path::Path, process::Command};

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

pub fn launch(command: &Command, node_fallback: bool, path_extended: bool) -> Value {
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

pub fn launch_environment(command: &Command) -> Value {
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
