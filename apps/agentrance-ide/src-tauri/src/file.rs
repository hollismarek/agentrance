use crate::project::OpenProject;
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

#[tauri::command]
pub async fn read_file(project: State<'_, OpenProject>, path: String) -> Result<String, String> {
    let root = project.root()?;
    tauri::async_runtime::spawn_blocking(move || read_text(&editable_path(&root, &path)?))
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
    use super::*;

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
