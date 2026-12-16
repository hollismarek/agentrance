use crate::Provider;
use std::path::{Path, PathBuf};

pub fn project_directory(path: &Path) -> Result<String, String> {
    if !path.is_absolute() || !path.is_dir() {
        return Err("Choose an existing absolute project folder; the selected folder is missing or invalid".into());
    }
    // dunce preserves verbatim paths when necessary, normalizing them only when safe.
    dunce::canonicalize(path)
        .map_err(|e| format!("Cannot access project directory '{}': {e}", path.display()))?
        .into_os_string()
        .into_string()
        .map_err(|_| "The project path is not valid Unicode".into())
}

pub(crate) fn runnable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub(crate) fn provider_path_override(provider: &Provider) -> Option<&str> {
    provider.env.iter().find(|(key, _)| {
        if cfg!(windows) { key.eq_ignore_ascii_case("PATH") } else { key.as_str() == "PATH" }
    }).map(|(_, value)| value.as_str())
}

pub(crate) fn configured_provider_path(provider: &Provider) -> Result<Option<std::ffi::OsString>, String> {
    let override_path = provider_path_override(provider).map(std::ffi::OsString::from);
    if provider.path_additions.is_empty() {
        return Ok(override_path);
    }
    for directory in &provider.path_additions {
        if !Path::new(directory).is_absolute() || directory.contains('\0') {
            return Err(format!("{}: enter an absolute directory in Additional PATH directories.", provider.name));
        }
    }
    let base = override_path.or_else(|| std::env::var_os("PATH")).unwrap_or_default();
    let inherited = (!base.is_empty()).then(|| std::env::split_paths(&base)).into_iter().flatten();
    std::env::join_paths(inherited.chain(provider.path_additions.iter().map(PathBuf::from)))
        .map(Some)
        .map_err(|error| format!("{}: could not combine PATH directories: {error}", provider.name))
}

pub(crate) fn provider_command(
    provider: &Provider,
    executable: &Path,
    resolved: bool,
) -> Result<(std::process::Command, bool), String> {
    let configured_path = configured_provider_path(provider)?;
    let inherited = std::env::var_os("PATH");
    let search_path = configured_path.as_deref().or(inherited.as_deref()).unwrap_or_default();
    let runtime_path = resolved.then(|| crate::discovery::provider_runtime_path(provider, executable, search_path)).flatten();
    let mut command = std::process::Command::new(executable);
    command.args(&provider.args).envs(&provider.env).current_dir(&provider.cwd);
    let node_fallback = runtime_path.is_some();
    if let Some(path) = runtime_path.or(configured_path) {
        command.env("PATH", path);
    }
    Ok((command, node_fallback))
}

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

pub fn provider_executable(provider: &Provider) -> Result<PathBuf, String> {
    let configured = Path::new(&provider.executable);
    let resolved = if configured.is_absolute() {
        configured.to_path_buf()
    } else {
        // Relative executable paths depend on launch CWD. Require an absolute path
        // or a bare name searched only in explicit, absolute PATH directories.
        if provider.executable.contains(['/', '\\']) {
            return Err("Provider executable must be an absolute path or a name on PATH. Update Settings.".into());
        }
        let path = configured_provider_path(provider)?
            .or_else(|| std::env::var_os("PATH"))
            .unwrap_or_default();
        let mut found = None;
        for directory in std::env::split_paths(&path).filter(|p| p.is_absolute()) {
            let candidate = directory.join(configured);
            #[cfg(windows)]
            let candidates = if configured.extension().is_none() {
                vec![
                    candidate.with_extension("exe"),
                    candidate.with_extension("com"),
                    candidate.with_extension("cmd"),
                    candidate.with_extension("bat"),
                ]
            } else {
                vec![candidate]
            };
            #[cfg(not(windows))]
            let candidates = vec![candidate];
            if let Some(candidate) = candidates.into_iter().find(|p| runnable(p)) {
                found = Some(candidate);
                break;
            }
        }
        found.ok_or_else(|| format!("Cannot find provider executable '{}'. Install the provider CLI, then set its absolute executable path in Menu → Settings. Desktop apps may have a different PATH than your terminal.",provider.executable))?
    };
    #[cfg(windows)]
    if resolved
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
    {
        return Err("Windows .cmd/.bat wrappers are not launched through a shell. For an npm-installed provider, set executable to the absolute path to node.exe and put the provider's JavaScript entry file first in args. Native .exe providers can be configured directly.".into());
    }
    if !runnable(&resolved) {
        return Err(format!("Provider executable '{}' is missing or not executable. Update Menu → Settings with an installed CLI's absolute path.",resolved.display()));
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn provider(executable: String) -> Provider {
        Provider {
            id: "test".into(),
            name: "Test".into(),
            executable,
            args: vec![],
            env: Default::default(),
            path_additions: Vec::new(),
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        }
    }
    #[test]
    fn resolves_absolute_executable_and_explicit_path_without_shell_interpretation() {
        let exe = std::env::current_exe().unwrap();
        assert_eq!(
            provider_executable(&provider(exe.to_string_lossy().into_owned())).unwrap(),
            exe
        );
        let mut p = provider(exe.file_name().unwrap().to_string_lossy().into_owned());
        p.env.insert(
            "PATH".into(),
            std::env::join_paths([exe.parent().unwrap()])
                .unwrap()
                .into_string()
                .unwrap(),
        );
        assert_eq!(provider_executable(&p).unwrap(), exe);
        assert!(provider_executable(&provider("relative/provider".into()))
            .unwrap_err()
            .contains("absolute path"));
        p.executable = "missing-provider-unique;echo secret".into();
        assert!(provider_executable(&p)
            .unwrap_err()
            .contains("Cannot find provider"));
    }
    #[test]
    fn additional_paths_are_used_for_executable_lookup_and_launch() {
        let executable = std::env::current_exe().unwrap();
        let directory = executable.parent().unwrap();
        let base = tempfile::tempdir().unwrap();
        let mut p = provider(executable.file_name().unwrap().to_string_lossy().into_owned());
        p.env.insert("PATH".into(), base.path().to_string_lossy().into_owned());
        p.path_additions.push(directory.to_string_lossy().into_owned());

        assert_eq!(provider_executable(&p).unwrap(), executable);
        let (command, fallback) = provider_command(&p, &executable, true).unwrap();
        assert!(!fallback);
        let path = command.get_envs()
            .find_map(|(key, value)| (key == "PATH").then_some(value).flatten())
            .unwrap();
        assert_eq!(std::env::split_paths(path).collect::<Vec<_>>(), [base.path(), directory]);

        p.path_additions.push("relative/bin".into());
        assert!(provider_executable(&p).unwrap_err().contains("absolute directory"));
    }
    #[test]
    fn project_paths_support_spaces_unicode_and_reject_missing_roots() {
        let root =
            std::env::temp_dir().join(format!("agentrance project ü {}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let normalized = project_directory(&root).unwrap();
        assert_eq!(
            dunce::canonicalize(&root).unwrap(),
            PathBuf::from(&normalized)
        );
        assert!(project_directory(&root.join("missing")).is_err());
        assert!(project_directory(Path::new(".")).is_err());
        #[cfg(windows)]
        assert_eq!(
            project_directory(&std::fs::canonicalize(&root).unwrap()).unwrap(),
            normalized
        );
        #[cfg(windows)]
        assert!(
            !normalized.starts_with(r"\\?\"),
            "ordinary paths should be provider-compatible"
        );
        std::fs::remove_dir(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn batch_wrappers_get_actionable_error() {
        assert!(provider_executable(&provider(r"C:\provider.cmd".into()))
            .unwrap_err()
            .contains("node.exe"));
    }
}
