use std::path::Path;

#[tauri::command]
pub async fn open_project_in_editor(
    project: String,
    file: Option<String>,
    editor: String,
) -> Result<(), String> {
    let target = tauri::async_runtime::spawn_blocking(move || {
        let (_, path) = crate::project_file::project_path(&project, file.as_deref().unwrap_or(""))?;
        if file.is_some() && !path.is_file() {
            return Err("The selected path is not a regular file.".to_string());
        }
        if file.is_none() && !path.is_dir() {
            return Err("The project folder is unavailable.".to_string());
        }
        Ok((path, file.is_some(), editor))
    })
    .await
    .map_err(|error| error.to_string())??;

    let (path, is_file, editor) = target;
    let mut command = if !editor.is_empty() {
        editor_command(Path::new(&editor), &path)?
    } else {
        return open_default(&path, is_file).await;
    };
    launch_editor(&mut command).await
}

async fn launch_editor(command: &mut tokio::process::Command) -> Result<(), String> {
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not launch the configured editor: {error}"))?;
    // Catch launchers that reject the request promptly without waiting for
    // the user to close a graphical editor.
    match tokio::time::timeout(std::time::Duration::from_millis(750), child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(status)) => Err(format!(
            "The configured editor exited with {status}. Check its path in Settings."
        )),
        Ok(Err(error)) => Err(format!("Could not check the editor launch: {error}")),
        Err(_) => {
            tokio::spawn(async move {
                let _ = child.wait().await;
            });
            Ok(())
        }
    }
}

fn editor_command(editor: &Path, target: &Path) -> Result<tokio::process::Command, String> {
    if !editor.is_absolute() {
        return Err("Set an absolute editor path in Settings.".into());
    }
    #[cfg(target_os = "macos")]
    if editor.is_dir()
        && editor
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("app"))
    {
        let mut command = tokio::process::Command::new("/usr/bin/open");
        command.arg("-a").arg(editor).arg("--").arg(target);
        return Ok(command);
    }
    #[cfg(target_os = "windows")]
    if !editor
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
    {
        return Err("Choose a native editor .exe in Settings.".into());
    }
    if !crate::platform::runnable(editor) {
        return Err("The editor configured in Settings is missing or cannot be executed.".into());
    }
    let mut command = tokio::process::Command::new(editor);
    command.arg(target);
    Ok(command)
}

#[cfg(target_os = "linux")]
async fn open_default(path: &Path, is_file: bool) -> Result<(), String> {
    let path = path.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        use gtk::gio::{self, prelude::*};
        let file = gio::File::for_path(path);
        if is_file {
            let editor = gio::AppInfo::default_for_type("text/plain", false).ok_or(
                "No default text editor is configured. Set an editor in Agentrance Settings.",
            )?;
            editor.launch(&[file], gio::AppLaunchContext::NONE)
        } else {
            gio::AppInfo::launch_default_for_uri(&file.uri(), gio::AppLaunchContext::NONE)
        }
        .map_err(|error| format!("Could not open the project path: {error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(target_os = "macos")]
async fn open_default(path: &Path, is_file: bool) -> Result<(), String> {
    let mut command = tokio::process::Command::new("/usr/bin/open");
    if is_file {
        command.arg("-t");
    }
    let status = command
        .arg("--")
        .arg(path)
        .status()
        .await
        .map_err(|error| format!("Could not open the project path: {error}"))?;
    if !status.success() {
        return Err(
            "macOS could not open the project path. Check Settings for an editor override.".into(),
        );
    }
    Ok(())
}

#[cfg(target_os = "windows")]
async fn open_default(path: &Path, is_file: bool) -> Result<(), String> {
    let root =
        std::env::var_os("SystemRoot").ok_or("Could not locate the Windows system directory.")?;
    let executable = Path::new(&root).join(if is_file {
        "System32/notepad.exe"
    } else {
        "explorer.exe"
    });
    if !executable.is_absolute() {
        return Err("Could not locate the Windows system directory.".into());
    }
    let mut child = tokio::process::Command::new(executable)
        .arg(path)
        .spawn()
        .map_err(|error| format!("Could not open the project path: {error}"))?;
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_immediate_editor_failure_is_reported() {
        let mut command = tokio::process::Command::new("/bin/sh");
        command.args(["-c", "exit 7"]);
        let error = launch_editor(&mut command).await.unwrap_err();
        assert!(error.contains("7"), "{error}");
    }
}
