use crate::{file_preview::{open_bytes, OpenedFile}, project::OpenProject};
use agentrance_project::project_path;
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};

fn editable_path(root: &str, relative: &str) -> Result<PathBuf, String> {
    let (root, path) = project_path(root, relative)?;
    if !path.is_file() || path != root.join(relative) {
        return Err("Choose a regular file inside the project.".into());
    }
    Ok(path)
}

fn read_text(path: &Path) -> Result<String, String> {
    let text = fs::read_to_string(path).map_err(|error| {
        if error.kind() == io::ErrorKind::InvalidData {
            "The editor supports UTF-8 text files.".into()
        } else {
            format!("Could not read the file: {error}")
        }
    })?;
    if text.contains('\0') {
        return Err("The editor supports UTF-8 text files.".into());
    }
    Ok(text)
}

fn write_text(root: &str, relative: &str, original: &str, text: &str) -> Result<(), String> {
    if text.contains('\0') {
        return Err("The editor supports UTF-8 text files.".into());
    }

    let path = editable_path(root, relative)?;
    let folder = path.parent().ok_or("The file has no parent folder.")?;
    let mut pending = tempfile::NamedTempFile::new_in(folder)
        .map_err(|error| format!("Could not prepare the save: {error}"))?;
    let permissions = fs::metadata(&path)
        .map_err(|error| format!("Could not inspect the file: {error}"))?
        .permissions();
    if permissions.readonly() {
        return Err("The file is read-only.".into());
    }
    pending
        .write_all(text.as_bytes())
        .and_then(|_| pending.as_file().set_permissions(permissions))
        .and_then(|_| pending.as_file().sync_all())
        .map_err(|error| format!("Could not write the file: {error}"))?;
    if editable_path(root, relative)? != path || read_text(&path)? != original {
        return Err("The file changed on disk. Your edits were kept in the editor.".into());
    }

    pending
        .persist(&path)
        .map_err(|error| format!("Could not replace the file: {}", error.error))?;
    Ok(())
}

pub(crate) fn create_entry(root: &str, relative: &str, directory: bool) -> Result<(), String> {
    let path = Path::new(relative);
    if relative.contains(['\\', ':'])
        || relative
            .split('/')
            .any(|part| part.is_empty() || matches!(part, "." | ".."))
        || !path
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        return Err("Enter a project-relative path using forward slashes.".into());
    }
    let name = path.file_name().ok_or("Enter a name.")?;
    #[cfg(windows)]
    {
        let name = name.to_string_lossy();
        let stem = name
            .split('.')
            .next()
            .unwrap_or("")
            .trim_end()
            .to_ascii_uppercase();
        if name.ends_with([' ', '.'])
            || matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || ((stem.starts_with("COM") || stem.starts_with("LPT"))
                && matches!(
                    &stem[3..],
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                ))
        {
            return Err("Choose a valid Windows file or folder name.".into());
        }
    }
    let parent = path
        .parent()
        .and_then(Path::to_str)
        .ok_or("Enter a valid parent folder.")?;
    let (root, folder) = project_path(root, parent)?;
    if folder != root.join(parent) || !folder.is_dir() {
        return Err("Choose an existing project folder without symbolic links.".into());
    }
    let target = folder.join(name);
    let result = if directory {
        fs::create_dir(target)
    } else {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)
            .map(drop)
    };
    result.map_err(|error| format!("Could not create the item: {error}"))
}

#[tauri::command]
pub async fn create_project_entry(
    project: State<'_, OpenProject>,
    expected_project: String,
    path: String,
    directory: bool,
) -> Result<(), String> {
    let root = project.root()?;
    if root != expected_project {
        return Err("The selected project changed.".into());
    }
    tauri::async_runtime::spawn_blocking(move || create_entry(&root, &path, directory))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn trash_project_file(
    app: AppHandle,
    project: State<'_, OpenProject>,
    expected_project: String,
    path: String,
    unsaved: bool,
) -> Result<bool, String> {
    let root = project.root()?;
    if root != expected_project {
        return Err("The selected project changed.".into());
    }
    let target = editable_path(&root, &path)?;
    let before = fs::metadata(&target).map_err(|error| error.to_string())?;
    let message = if unsaved {
        format!("Move “{path}” to Trash? Unsaved edits in the open tab will be discarded.")
    } else {
        format!("Move “{path}” to Trash?")
    };
    let approved = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .message(message)
            .title("Move file to Trash")
            .buttons(MessageDialogButtons::OkCancelCustom("Move to Trash".into(), "Cancel".into()))
            .blocking_show()
    })
    .await
    .map_err(|error| error.to_string())?;
    if !approved {
        return Ok(false);
    }
    if project.root()? != root {
        return Err("The selected project changed.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let current = editable_path(&root, &path)?;
        let after = fs::metadata(&current).map_err(|error| error.to_string())?;
        if current != target || before.len() != after.len() || before.modified().ok() != after.modified().ok() {
            return Err("The file changed while awaiting confirmation.".into());
        }
        trash::delete(current).map_err(|error| format!("Could not move the file to Trash: {error}"))?;
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_file(project: State<'_, OpenProject>, path: String) -> Result<OpenedFile, String> {
    let root = project.root()?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = editable_path(&root, &path)?;
        let bytes = fs::read(file).map_err(|error| format!("Could not read the file: {error}"))?;
        Ok(open_bytes(Path::new(&path), bytes))
    })
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_file(
    project: State<'_, OpenProject>,
    path: String,
    original: String,
    text: String,
) -> Result<(), String> {
    let root = project.root()?;
    tauri::async_runtime::spawn_blocking(move || write_text(&root, &path, &original, &text))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn confirm_unsaved_files(app: AppHandle, count: usize) -> Result<&'static str, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let save = if count > 1 { "Save All" } else { "Save" };
        let message = if count == 1 {
            "Save changes to this file before continuing?".into()
        } else {
            format!("Save changes to {count} files before continuing?")
        };
        let result = app
            .dialog()
            .message(message)
            .title("Unsaved changes")
            .buttons(MessageDialogButtons::YesNoCancelCustom(
                save.into(),
                "Discard".into(),
                "Cancel".into(),
            ))
            .blocking_show_with_result();
        match result {
            MessageDialogResult::Yes => "save",
            MessageDialogResult::No => "discard",
            MessageDialogResult::Custom(label) if label == save => "save",
            MessageDialogResult::Custom(label) if label == "Discard" => "discard",
            _ => "cancel",
        }
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn creates_project_entries_without_overwriting_or_escaping() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().to_str().unwrap();
        create_entry(root, "notes", true).unwrap();
        create_entry(root, "notes/today.md", false).unwrap();
        std::fs::write(project.path().join("notes/today.md"), "existing").unwrap();
        assert!(create_entry(root, "notes/today.md", false).is_err());
        assert_eq!(
            std::fs::read_to_string(project.path().join("notes/today.md")).unwrap(),
            "existing"
        );
        assert!(create_entry(root, "../outside.md", false).is_err());
        assert!(create_entry(root, "missing/nested", true).is_err());
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            std::os::unix::fs::symlink(outside.path(), project.path().join("link")).unwrap();
            assert!(create_entry(root, "link/outside.md", false).is_err());
            assert!(!outside.path().join("outside.md").exists());
        }
    }

    use super::*;

    #[test]
    fn trash_target_validation_accepts_regular_files_only() {
        let temp = tempfile::tempdir().unwrap();
        let root = agentrance_project::project_directory(temp.path()).unwrap();
        fs::write(temp.path().join("sample.pdf"), b"file").unwrap();
        fs::create_dir(temp.path().join("folder")).unwrap();
        assert!(editable_path(&root, "sample.pdf").is_ok());
        assert!(editable_path(&root, "folder").is_err());
        assert!(editable_path(&root, "../sample.pdf").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("sample.pdf", temp.path().join("link.pdf")).unwrap();
            assert!(editable_path(&root, "link.pdf").is_err());
        }
        assert!(temp.path().join("sample.pdf").is_file());
    }

    #[test]
    fn saves_text_and_preserves_external_edits() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().to_str().unwrap();
        let file = project.path().join("test.txt");
        fs::write(&file, "before\r\n").unwrap();
        assert_eq!(read_text(&file).unwrap(), "before\r\n");
        write_text(root, "test.txt", "before\r\n", "after\r\n").unwrap();
        assert!(write_text(root, "test.txt", "before\r\n", "stale").is_err());
        assert_eq!(read_text(&file).unwrap(), "after\r\n");
    }

    #[test]
    fn opens_and_saves_text_beyond_the_previous_four_mib_limit() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().to_str().unwrap();
        let file = project.path().join("large.txt");
        let original = "line\n".repeat(1_000_000);
        fs::write(&file, &original).unwrap();
        assert!(read_text(&file).unwrap() == original);
        let edited = format!("{original}last line\n");
        write_text(root, "large.txt", &original, &edited).unwrap();
        assert!(read_text(&file).unwrap() == edited);
    }

    #[test]
    fn rejects_binary_and_paths_outside_the_project() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("project");
        fs::create_dir(&root).unwrap();
        let outside = folder.path().join("outside");
        fs::write(&outside, "external").unwrap();
        let binary = root.join("binary");
        fs::write(&binary, b"a\0b").unwrap();
        assert!(read_text(&binary).is_err());
        assert!(write_text(root.to_str().unwrap(), "../outside", "external", "lost").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
            assert!(write_text(root.to_str().unwrap(), "link", "external", "lost").is_err());
        }
        assert_eq!(fs::read_to_string(outside).unwrap(), "external");
    }
}
