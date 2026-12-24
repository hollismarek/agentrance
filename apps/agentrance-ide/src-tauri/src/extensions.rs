use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

static REGISTRY: Mutex<()> = Mutex::new(());

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    schema_version: u32,
    id: String,
    name: String,
    version: String,
    host_api_major: u32,
    executable: PathBuf,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    platforms: Vec<String>,
    #[serde(default)]
    activation_files: Vec<String>,
    #[serde(default)]
    contributions: Vec<Contribution>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "kind", deny_unknown_fields)]
enum Contribution {
    Explorer {
        label: String,
    },
    Build {
        label: String,
    },
    Debugger {
        label: String,
    },
    Command {
        id: String,
        label: String,
        placement: Placement,
    },
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Placement {
    Menu,
    Toolbar,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extension {
    path: PathBuf,
    manifest: Manifest,
    enabled: bool,
}

fn read_manifest(path: &Path) -> Result<Manifest, String> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|error| error.to_string())?
        .take(256 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > 256 * 1024 {
        return Err("Extension manifest exceeds 256 KiB.".into());
    }
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if manifest.schema_version != 1 || manifest.host_api_major != 1 {
        return Err("This extension requires a different manifest or host API version.".into());
    }
    if manifest.id.is_empty()
        || !manifest
            .id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-_".contains(&byte))
        || manifest.name.trim().is_empty()
        || manifest.version.trim().is_empty()
        || manifest.executable.as_os_str().is_empty()
    {
        return Err("The extension needs a valid ID, name, version, and worker executable.".into());
    }
    if manifest
        .platforms
        .iter()
        .any(|platform| !matches!(platform.as_str(), "linux" | "macos" | "windows"))
    {
        return Err("Supported platform names are linux, macos, and windows.".into());
    }
    let mut command_ids = std::collections::HashSet::new();
    for contribution in &manifest.contributions {
        if let Contribution::Command { id, .. } = contribution {
            if id.trim().is_empty() || !command_ids.insert(id) {
                return Err("Extension commands need unique, nonempty IDs.".into());
            }
        }
    }
    Ok(manifest)
}

fn load(path: &Path) -> Result<Vec<Extension>, String> {
    match fs::read(path) {
        Ok(data) => serde_json::from_slice(&data).map_err(|error| error.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.to_string()),
    }
}

fn registry_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("extensions.json"))
}

fn update(
    app: &AppHandle,
    change: impl FnOnce(&mut Vec<Extension>) -> Result<(), String>,
) -> Result<Vec<Extension>, String> {
    let _guard = REGISTRY.lock().map_err(|error| error.to_string())?;
    let path = registry_path(app)?;
    let mut entries = load(&path)?;
    change(&mut entries)?;
    let mut pending =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing app data directory.")?)
            .map_err(|error| error.to_string())?;
    serde_json::to_writer(pending.as_file_mut(), &entries).map_err(|error| error.to_string())?;
    pending.persist(path).map_err(|error| error.to_string())?;
    Ok(entries)
}

#[tauri::command]
pub fn list_extensions(app: AppHandle) -> Result<Vec<Extension>, String> {
    load(&registry_path(&app)?)
}

#[tauri::command]
pub async fn add_extension(app: AppHandle) -> Result<Option<Vec<Extension>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("Extension manifest", &["json"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|error| error.to_string())?;
        let path = fs::canonicalize(path).map_err(|error| error.to_string())?;
        let manifest = read_manifest(&path)?;
        update(&app, move |entries| {
            if entries
                .iter()
                .any(|entry| entry.manifest.id == manifest.id || entry.path == path)
            {
                return Err("This extension is already registered.".into());
            }
            entries.push(Extension {
                path,
                manifest,
                enabled: false,
            });
            Ok(())
        })
        .map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionAction {
    Enable,
    Disable,
    Reload,
    Remove,
}

#[tauri::command]
pub fn update_extension(
    app: AppHandle,
    id: String,
    action: ExtensionAction,
) -> Result<Vec<Extension>, String> {
    update(&app, |entries| {
        let index = entries
            .iter()
            .position(|entry| entry.manifest.id == id)
            .ok_or("Extension is not registered.")?;
        let entry = &mut entries[index];
        match action {
            ExtensionAction::Enable => entry.enabled = true,
            ExtensionAction::Disable => entry.enabled = false,
            ExtensionAction::Remove => {
                entries.remove(index);
            }
            ExtensionAction::Reload => {
                let manifest = read_manifest(&entry.path)?;
                if manifest.id != id {
                    return Err("The manifest ID changed. Register it as a new extension.".into());
                }
                entry.manifest = manifest;
                entry.enabled = false;
            }
        }
        Ok(())
    })
}

#[derive(Default)]
pub struct WorkerProbe(Mutex<Option<Option<tokio::sync::oneshot::Sender<()>>>>);

impl WorkerProbe {
    pub fn cancel(&self) {
        if let Ok(mut running) = self.0.lock() {
            if let Some(cancel) = running.as_mut().and_then(Option::take) {
                let _ = cancel.send(());
            }
        }
    }
}

struct ProbeGuard<'a>(&'a WorkerProbe);

impl Drop for ProbeGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut running) = self.0 .0.lock() {
            *running = None;
        }
    }
}

#[tauri::command]
pub fn cancel_worker_probe(probe: tauri::State<'_, WorkerProbe>) {
    probe.cancel();
}

#[tauri::command]
pub async fn test_extension_worker(
    app: AppHandle,
    project: tauri::State<'_, crate::project::OpenProject>,
    probe: tauri::State<'_, WorkerProbe>,
    id: String,
) -> Result<Vec<String>, String> {
    let (sender, mut cancelled) = tokio::sync::oneshot::channel();
    {
        let mut running = probe.0.lock().map_err(|error| error.to_string())?;
        if running.is_some() {
            return Err("A worker test is already running.".into());
        }
        *running = Some(Some(sender));
    }
    let _guard = ProbeGuard(&probe);
    let root = project.root()?;
    let entry = load(&registry_path(&app)?)?
        .into_iter()
        .find(|entry| entry.manifest.id == id && entry.enabled)
        .ok_or("Enable the registered extension before testing its worker.")?;
    if read_manifest(&entry.path)? != entry.manifest {
        return Err("The manifest changed. Reload it and review it before testing.".into());
    }
    if !entry.manifest.platforms.is_empty()
        && !entry
            .manifest
            .platforms
            .iter()
            .any(|platform| platform == std::env::consts::OS)
    {
        return Err("This extension does not declare support for this platform.".into());
    }
    let executable = entry
        .path
        .parent()
        .ok_or("Manifest has no parent directory.")?
        .join(&entry.manifest.executable);
    let executable =
        fs::canonicalize(executable).map_err(|error| format!("Worker executable: {error}"))?;
    if !executable.is_file() {
        return Err("The worker executable is not a file.".into());
    }
    let args = serde_json::to_string(&entry.manifest.args).map_err(|error| error.to_string())?;
    let location = if entry
        .path
        .parent()
        .is_some_and(|directory| executable.starts_with(directory))
    {
        ""
    } else {
        "\nThe executable resolves outside the manifest directory."
    };
    let message = format!(
        "Run {} with your OS account’s permissions in this project?\n\nWorker: {}\nArguments (JSON array): {}\nProject: {}{}",
        entry.manifest.name,
        executable.display(),
        args,
        root,
        location,
    );
    let dialog_app = app.clone();
    let approved = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .message(message)
            .title("Test extension worker")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Run Worker".into(),
                "Cancel".into(),
            ))
            .blocking_show()
    })
    .await
    .map_err(|error| error.to_string())?;
    if !approved {
        return Err("Worker test cancelled.".into());
    }
    if project.root()? != root {
        return Err("The project changed before worker initialization.".into());
    }
    if !load(&registry_path(&app)?)?.iter().any(|current| {
        current.enabled && current.path == entry.path && current.manifest == entry.manifest
    }) || read_manifest(&entry.path)? != entry.manifest
    {
        return Err("The extension changed during approval. Review it and try again.".into());
    }
    let capabilities = tokio::select! {
        biased;
        _ = &mut cancelled => return Err("Worker test cancelled.".into()),
        result = tokio::time::timeout(std::time::Duration::from_secs(5), initialize_worker(&executable, &root, &entry.manifest)) => {
            result.map_err(|_| "The worker did not initialize within five seconds.")??
        }
    };
    if project.root()? != root {
        return Err("The project changed during worker initialization.".into());
    }
    Ok(capabilities)
}

async fn initialize_worker(
    executable: &Path,
    root: &str,
    manifest: &Manifest,
) -> Result<Vec<String>, String> {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    let mut command = tokio::process::Command::new(executable);
    command
        .args(&manifest.args)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);

    #[cfg(unix)]
    command.process_group(0);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start worker: {error}"))?;
    #[cfg(unix)]
    let group = WorkerProcessGroup(child.id());
    let result = async {
        let mut input = child.stdin.take().ok_or("Worker stdin unavailable.")?;
        let output = child.stdout.take().ok_or("Worker stdout unavailable.")?;
        let capabilities: std::collections::BTreeSet<_> = manifest.contributions.iter().map(|contribution| match contribution {
            Contribution::Explorer { .. } => "explorer",
            Contribution::Build { .. } => "build",
            Contribution::Debugger { .. } => "debugger",
            Contribution::Command { .. } => "command",
        }).collect();
        let request = serde_json::json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": { "hostApiMajor": 1, "projectRoot": root, "capabilities": capabilities },
        });
        let mut request = serde_json::to_vec(&request).map_err(|error| error.to_string())?;
        request.push(b'\n');
        input.write_all(&request).await.map_err(|error| error.to_string())?;
        let mut reply = Vec::new();
        BufReader::new(output).take(65_537).read_until(b'\n', &mut reply)
            .await.map_err(|error| error.to_string())?;
        if reply.len() > 65_536 || reply.last() != Some(&b'\n') {
            return Err("Worker initialization must return one newline-terminated JSON message up to 64 KiB.".into());
        }
        let reply: serde_json::Value = serde_json::from_slice(&reply)
            .map_err(|error| format!("Invalid worker initialization response: {error}"))?;
        if reply["jsonrpc"] != "2.0" || reply["id"] != 1 {
            return Err("Worker initialization response has an invalid protocol version or request ID.".into());
        }
        if let Some(message) = reply["error"]["message"].as_str() {
            return Err(format!("Worker rejected initialization: {message}"));
        }
        let result = &reply["result"];
        if result["hostApiMajor"] != 1 {
            return Err("Worker did not negotiate host API version 1.".into());
        }
        let negotiated: Vec<String> = serde_json::from_value(result["capabilities"].clone())
            .map_err(|_| "Worker did not return a valid capability list.")?;
        if negotiated.iter().any(|capability| !capabilities.contains(capability.as_str())) {
            return Err("Worker returned an undeclared capability.".into());
        }
        Ok(negotiated)
    }.await;
    #[cfg(unix)]
    drop(group);
    let _ = child.kill().await;
    result
}

#[cfg(unix)]
struct WorkerProcessGroup(Option<u32>);

#[cfg(unix)]
impl Drop for WorkerProcessGroup {
    fn drop(&mut self) {
        if let Some(id) = self.0 {
            // The child was spawned as leader of its own process group.
            unsafe {
                libc::kill(-(id as libc::pid_t), libc::SIGKILL);
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn worker_cleanup_stops_a_child_in_its_process_group() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().to_str().unwrap();
        let manifest: Manifest = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1, "hostApiMajor": 1, "id": "test", "name": "Test",
            "version": "0.1.0", "executable": "/bin/sh",
            "args": ["-c", r#"read -r request
                (sleep 0.3; touch survived) &
                printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"hostApiMajor":1,"capabilities":[]}}'
                wait"#]
        })).unwrap();
        tokio::time::timeout(
            std::time::Duration::from_secs(2),
            initialize_worker(Path::new("/bin/sh"), root, &manifest),
        )
        .await
        .unwrap()
        .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        assert!(!project.path().join("survived").exists());
    }

    #[tokio::test]
    async fn worker_negotiates_over_stdio() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().to_str().unwrap();
        let manifest: Manifest = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1, "hostApiMajor": 1, "id": "test", "name": "Test",
            "version": "0.1.0", "executable": "/bin/sh",
            "args": ["-c", r#"read -r request; test "$PWD" = "$1" || exit 1
                case "$request" in *initialize*) ;; *) exit 1;; esac
                printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"hostApiMajor":1,"capabilities":["explorer"]}}'"#,
                "worker", root],
            "contributions": [{"kind":"explorer","label":"Test tree"}]
        })).unwrap();
        let reply = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            initialize_worker(Path::new("/bin/sh"), root, &manifest),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(reply, ["explorer"]);
    }
}
