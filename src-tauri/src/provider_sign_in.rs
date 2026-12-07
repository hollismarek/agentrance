use crate::{platform, Provider};
use std::{path::Path, time::Duration};
use tokio::process::Command;

#[tauri::command]
pub async fn sign_in_to_kiro(provider: Provider) -> Result<(), String> {
    let executable = platform::provider_executable(&provider)?;
    if !executable
        .file_stem()
        .is_some_and(|name| name.eq_ignore_ascii_case("kiro-cli"))
    {
        return Err("Sign-in is available for a Kiro CLI executable.".into());
    }

    #[cfg(target_os = "macos")]
    let (mut command, login_script) = macos_login_command(&executable, &provider)?;
    #[cfg(not(target_os = "macos"))]
    let mut command = {
        let mut command = login_command(&executable)?;
        command.envs(&provider.env);
        if !provider.path_additions.is_empty() {
            if let Some(path) = platform::configured_provider_path(&provider)? {
                command.env("PATH", path);
            }
        }
        command
    };
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not open Kiro sign-in: {error}"))?;
    #[cfg(target_os = "macos")]
    tokio::spawn(async move {
        // Terminal starts the shell asynchronously. The script also removes
        // itself on entry, so the configured values are short-lived.
        tokio::time::sleep(Duration::from_secs(120)).await;
        drop(login_script);
    });
    if let Ok(status) = tokio::time::timeout(Duration::from_millis(750), child.wait()).await {
        let status = status.map_err(|error| format!("Could not open Kiro sign-in: {error}"))?;
        return if status.success() {
            Ok(())
        } else {
            Err(format!(
                "Kiro sign-in exited with {status}. Try running kiro-cli login in your terminal."
            ))
        };
    }
    // The terminal owns the interactive login. Reap the launcher without
    // making Agentrance wait for the user to finish signing in.
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

#[cfg(windows)]
fn login_command(executable: &Path) -> Result<Command, String> {
    let mut command = Command::new(executable);
    command.creation_flags(0x00000010); // CREATE_NEW_CONSOLE
    command.arg("login");
    Ok(command)
}

#[cfg(target_os = "macos")]
fn macos_login_command(
    executable: &Path,
    provider: &Provider,
) -> Result<(Command, tempfile::NamedTempFile), String> {
    use std::io::Write;

    fn shell_quote(text: &str) -> String {
        format!("'{}'", text.replace('\'', "'\\''"))
    }

    let mut file = tempfile::NamedTempFile::new().map_err(|error| error.to_string())?;
    let executable = executable
        .to_str()
        .ok_or("The Kiro executable path is not valid Unicode.")?;
    // Only the private temporary path goes into Terminal history or launcher
    // arguments. Provider values are read by /bin/sh from the mode-0600 file.
    writeln!(file, "/bin/rm -f \"$0\" || exit 1").map_err(|error| error.to_string())?;
    for (key, value) in &provider.env {
        let mut bytes = key.bytes();
        if !bytes
            .next()
            .is_some_and(|byte| byte.is_ascii_alphabetic() || byte == b'_')
            || !bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        {
            return Err(format!(
                "Terminal sign-in cannot use environment variable name {key:?}."
            ));
        }
        writeln!(file, "export {}", shell_quote(&format!("{key}={value}")))
            .map_err(|error| error.to_string())?;
    }
    if !provider.path_additions.is_empty() {
        if let Some(path) = platform::configured_provider_path(provider)? {
            let path = path.to_str().ok_or("The provider PATH is not valid Unicode.")?;
            writeln!(file, "export {}", shell_quote(&format!("PATH={path}")))
                .map_err(|error| error.to_string())?;
        }
    }
    writeln!(file, "exec {} login", shell_quote(executable)).map_err(|error| error.to_string())?;
    file.flush().map_err(|error| error.to_string())?;

    let script = r#"
on run argv
    tell application "Terminal"
        activate
        do script ("/bin/sh " & (quoted form of (item 1 of argv)))
    end tell
end run
"#;
    let mut command = Command::new("/usr/bin/osascript");
    command.args(["-e", script, "--"]).arg(file.path());
    Ok((command, file))
}

#[cfg(target_os = "linux")]
fn login_command(executable: &Path) -> Result<Command, String> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let dirs = [
        std::path::PathBuf::from("/usr/bin"),
        std::path::PathBuf::from("/usr/local/bin"),
    ]
    .into_iter()
    .chain(std::env::split_paths(&path).filter(|dir| dir.is_absolute()));
    for directory in dirs {
        for (terminal, flag) in [
            ("x-terminal-emulator", "-e"),
            ("konsole", "-e"),
            ("gnome-terminal", "--"),
            ("xfce4-terminal", "-x"),
            ("kitty", "--"),
            ("alacritty", "-e"),
            ("foot", "--"),
            ("xterm", "-e"),
        ] {
            let terminal = directory.join(terminal);
            if platform::runnable(&terminal) {
                let mut command = Command::new(terminal);
                command.arg(flag).arg(executable).arg("login");
                return Ok(command);
            }
        }
    }
    Err(
        "No supported desktop terminal was found. Open your terminal and run kiro-cli login."
            .into(),
    )
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn login_command(_executable: &Path) -> Result<Command, String> {
    Err("Open your terminal and run kiro-cli login.".into())
}
