use crate::project::OpenProject;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::{
    io::{Read, Write},
    sync::{mpsc, Arc, Mutex},
};
use tauri::{
    ipc::{Channel, Response},
    AppHandle, Manager, State,
};

type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

#[derive(Default)]
pub struct ProjectTerminal(Mutex<Option<Session>>);

struct Session {
    id: u32,
    master: Box<dyn MasterPty + Send>,
    writer: Writer,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    credit: mpsc::SyncSender<()>,
}

impl ProjectTerminal {
    pub fn stop(&self, id: Option<u32>) {
        if let Ok(mut current) = self.0.lock() {
            if current
                .as_ref()
                .is_some_and(|session| id.is_none() || id == Some(session.id))
            {
                if let Some(session) = current.take() {
                    if let Ok(mut child) = session.child.lock() {
                        let _ = child.kill();
                    }
                }
            }
        }
    }

    fn with_session<T>(&self, id: u32, operation: impl FnOnce(&Session) -> T) -> Result<T, String> {
        let current = self.0.lock().map_err(|error| error.to_string())?;
        let session = current
            .as_ref()
            .filter(|session| session.id == id)
            .ok_or("The terminal session has ended.")?;
        Ok(operation(session))
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(1),
        rows: rows.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn project_shell(root: &str) -> CommandBuilder {
    let mut command = CommandBuilder::new_default_prog();
    command.cwd(root);
    command.env("TERM", "xterm-256color");
    command
}

fn integrate_shell(
    command: CommandBuilder,
) -> std::io::Result<(CommandBuilder, Option<tempfile::NamedTempFile>)> {
    #[cfg(unix)]
    if let Some(shell) = std::env::var_os("SHELL") {
        if std::path::Path::new(&shell)
            .file_name()
            .is_some_and(|name| name == "bash")
        {
            let mut startup = tempfile::NamedTempFile::new()?;
            startup.write_all(include_bytes!("terminal-bash.sh"))?;
            let mut integrated = CommandBuilder::new(shell);
            if let Some(root) = command.get_cwd() {
                integrated.cwd(root);
            }
            integrated.env("TERM", "xterm-256color");
            integrated.args([
                "--rcfile".as_ref(),
                startup.path().as_os_str(),
                "-i".as_ref(),
            ]);
            return Ok((integrated, Some(startup)));
        }
    }
    Ok((command, None))
}

#[tauri::command]
pub async fn start_terminal(
    app: AppHandle,
    project: State<'_, OpenProject>,
    id: u32,
    cols: u16,
    rows: u16,
    output: Channel<Response>,
) -> Result<(), String> {
    let root = project.root()?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ProjectTerminal>();
        let mut current = state.0.lock().map_err(|error| error.to_string())?;
        if current.is_some() {
            return Err("Stop the current terminal before starting another.".into());
        }

        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(|error| error.to_string())?;
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| error.to_string())?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| error.to_string())?;
        let (command, startup) =
            integrate_shell(project_shell(&root)).map_err(|error| error.to_string())?;
        let child = Arc::new(Mutex::new(
            pair.slave
                .spawn_command(command)
                .map_err(|error| error.to_string())?,
        ));
        drop(pair.slave);

        let (credit, ready) = mpsc::sync_channel(1);
        *current = Some(Session {
            id,
            master: pair.master,
            writer: Arc::new(Mutex::new(writer)),
            child: child.clone(),
            credit,
        });
        drop(current);

        std::thread::spawn(move || {
            let _startup = startup;
            let mut bytes = [0; 8192];
            // Keep at most one chunk in flight while xterm consumes output.
            while let Ok(count) = reader.read(&mut bytes) {
                if count == 0
                    || output.send(Response::new(bytes[..count].to_vec())).is_err()
                    || ready.recv().is_err()
                {
                    break;
                }
            }
            drop(reader);
            let terminal = app.state::<ProjectTerminal>();
            terminal.stop(Some(id));
            if let Ok(mut child) = child.lock() {
                let _ = child.wait();
            }
            let _ = output.send(Response::new(Vec::<u8>::new()));
        });

        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn terminal_consumed(terminal: State<'_, ProjectTerminal>, id: u32) {
    let _ = terminal.with_session(id, |session| session.credit.try_send(()));
}

#[tauri::command]
pub async fn write_terminal(
    terminal: State<'_, ProjectTerminal>,
    id: u32,
    data: String,
) -> Result<(), String> {
    let writer = terminal.with_session(id, |session| session.writer.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut writer = writer.lock().map_err(|error| error.to_string())?;
        writer
            .write_all(data.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn resize_terminal(
    terminal: State<'_, ProjectTerminal>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    terminal
        .with_session(id, |session| session.master.resize(size(cols, rows)))?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn stop_terminal(app: AppHandle, id: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<ProjectTerminal>().stop(Some(id)))
        .await
        .map_err(|error| error.to_string())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn interactive_pty_uses_project_directory_and_accepts_input() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let pair = native_pty_system().openpty(size(80, 24)).unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let mut shell = project_shell(root.to_str().unwrap());
        shell.env("SHELL", "/bin/sh");
        let mut child = pair.slave.spawn_command(shell).unwrap();
        drop(pair.slave);
        pair.master.resize(size(100, 30)).unwrap();

        // Echoed terminal input cannot match the marker and path on one line.
        writer
            .write_all(b"printf 'terminal-root=%s\\n' \"$PWD\"; exit\n")
            .unwrap();
        writer.flush().unwrap();
        let (send, receive) = mpsc::channel();
        std::thread::spawn(move || {
            let mut output = Vec::new();
            let _ = reader.read_to_end(&mut output); // Unix PTYs may report EIO on hangup.
            let _ = send.send(output);
        });
        let output = receive.recv_timeout(Duration::from_secs(5));
        if output.is_err() {
            let _ = child.kill();
        }
        let _ = child.wait();
        assert!(String::from_utf8_lossy(&output.unwrap())
            .contains(&format!("terminal-root={}\r\n", root.display())));
    }
}
