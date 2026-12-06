use std::path::{Path, PathBuf};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::{process::Stdio, time::Duration};
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
use tokio::process::Command;

fn terminal_directory(project: &str, directory: &str) -> Result<PathBuf, String> {
    let (_, path) = crate::project_file::project_path(project, directory)?;
    if !path.is_dir() {
        return Err("The selected folder is unavailable.".into());
    }
    Ok(path)
}

#[tauri::command]
pub async fn open_project_terminal(project: String, directory: String) -> Result<(), String> {
    let path =
        tauri::async_runtime::spawn_blocking(move || terminal_directory(&project, &directory))
            .await
            .map_err(|error| error.to_string())??;
    open_terminal(&path).await
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
async fn launch(command: &mut Command) -> Result<(), String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Could not open terminal: {error}"))?;
    match tokio::time::timeout(Duration::from_millis(750), child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(status)) => Err(format!("The terminal launcher exited with {status}.")),
        Ok(Err(error)) => Err(format!("Could not check the terminal launch: {error}")),
        Err(_) => {
            tokio::spawn(async move {
                let _ = child.wait().await;
            });
            Ok(())
        }
    }
}

#[cfg(target_os = "macos")]
async fn open_terminal(path: &Path) -> Result<(), String> {
    launch(
        Command::new("/usr/bin/open")
            .args(["-b", "com.apple.Terminal", "--"])
            .arg(path),
    )
    .await
}

#[cfg(windows)]
async fn open_terminal(path: &Path) -> Result<(), String> {
    let executable = PathBuf::from(
        std::env::var_os("SystemRoot").ok_or("Could not locate the Windows system directory.")?,
    )
    .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    if !executable.is_absolute() {
        return Err("Could not locate Windows PowerShell.".into());
    }
    // A new console must supply its own standard handles for interactive input.
    let mut command = Command::new(executable);
    let mut child = command
        .creation_flags(0x00000010)
        .current_dir(path)
        .spawn()
        .map_err(|error| format!("Could not open PowerShell: {error}"))?;
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

#[cfg(target_os = "linux")]
async fn open_terminal(path: &Path) -> Result<(), String> {
    let env_path = std::env::var_os("PATH").unwrap_or_default();
    let dirs: Vec<_> = std::env::split_paths(&env_path)
        .filter(|dir| dir.is_absolute())
        .chain([PathBuf::from("/usr/local/bin"), PathBuf::from("/usr/bin")])
        .collect();
    let mut failure = None;
    for (name, directory_flag) in [
        ("xdg-terminal-exec", Some("--dir=")),
        ("x-terminal-emulator", None),
        ("konsole", Some("--workdir")),
        ("gnome-terminal", Some("--working-directory")),
        ("xfce4-terminal", Some("--working-directory")),
        ("kgx", Some("--working-directory")),
        ("kitty", Some("--directory")),
        ("alacritty", Some("--working-directory")),
        ("foot", Some("--working-directory")),
        ("xterm", None),
    ] {
        let Some(executable) = dirs
            .iter()
            .map(|dir| dir.join(name))
            .find(|file| crate::platform::runnable(file))
        else {
            continue;
        };
        let mut command = Command::new(executable);
        command.current_dir(path);
        match directory_flag {
            Some("--dir=") => {
                let mut arg = std::ffi::OsString::from("--dir=");
                arg.push(path);
                command.arg(arg);
            }
            Some(flag) => {
                command.arg(flag).arg(path);
            }
            None => {}
        }
        match launch(&mut command).await {
            Ok(()) => return Ok(()),
            Err(error) => failure = Some(error),
        }
    }
    Err(failure.unwrap_or_else(|| "No supported desktop terminal was found.".into()))
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
async fn open_terminal(_path: &Path) -> Result<(), String> {
    Err("Opening a terminal is unavailable on this platform.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_only_directories_within_the_project() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().to_str().unwrap();
        let folder = project.path().join("folder with spaces");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(project.path().join("file.txt"), "").unwrap();
        assert_eq!(
            terminal_directory(root, "").unwrap(),
            dunce::canonicalize(project.path()).unwrap()
        );
        assert_eq!(
            terminal_directory(root, "folder with spaces").unwrap(),
            dunce::canonicalize(folder).unwrap()
        );
        for invalid in ["..", "missing", "file.txt"] {
            assert!(terminal_directory(root, invalid).is_err(), "{invalid}");
        }
    }
}
