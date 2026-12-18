pub use agentrance_acp::platform::*;

#[tauri::command]
pub(crate) fn inherited_environment_names() -> Vec<String> {
    let mut names: Vec<_> = std::env::vars_os().filter_map(|(key, _)| key.into_string().ok()).collect();
    names.sort_unstable();
    names
}

#[tauri::command]
pub(crate) fn inherited_environment_value(name: String) -> Option<String> {
    std::env::var_os(name).map(|value| value.to_string_lossy().into_owned())
}
