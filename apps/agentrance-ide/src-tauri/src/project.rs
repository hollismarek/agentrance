use agentrance_project::{list_directory, ProjectDirectory};
use std::{collections::BTreeSet, fs, path::Path, sync::Mutex};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

const SCAN_LIMIT: usize = 4_000;

#[derive(Default)]
pub struct OpenProject(Mutex<Option<String>>);

impl OpenProject {
    pub fn root(&self) -> Result<String, String> {
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .clone()
            .ok_or_else(|| "Open a project folder first.".into())
    }
}

static PROJECT_APPROVALS: Mutex<()> = Mutex::new(());

fn approved_projects(directory: &Path) -> Result<BTreeSet<String>, String> {
    match fs::read(directory.join("approved-projects.json")) {
        Ok(data) => serde_json::from_slice(&data).map_err(|error| error.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeSet::new()),
        Err(error) => Err(error.to_string()),
    }
}

fn update_approval(directory: &Path, path: String, approve: bool) -> Result<(), String> {
    let _guard = PROJECT_APPROVALS
        .lock()
        .map_err(|error| error.to_string())?;
    let mut projects = approved_projects(directory)?;
    let changed = if approve {
        projects.insert(path)
    } else {
        projects.remove(&path)
    };
    if !changed {
        return Ok(());
    }
    let mut pending =
        tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    serde_json::to_writer(pending.as_file_mut(), &projects).map_err(|error| error.to_string())?;
    pending
        .persist(directory.join("approved-projects.json"))
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn require_approved_project(directory: &Path, path: &str) -> Result<(), String> {
    if !approved_projects(directory)?.contains(path)
        || agentrance_project::project_directory(Path::new(path)).as_deref() != Ok(path)
    {
        return Err(
            "This project folder needs to be selected again through Open Project.".into(),
        );
    }
    Ok(())
}

fn reopen_project(directory: &Path, path: &str) -> Result<ProjectDirectory, String> {
    require_approved_project(directory, path)?;
    let listing = list_directory(path, "", false, SCAN_LIMIT)?;
    if listing.project != path {
        return Err(
            "The saved project now points to a different folder. Select it through Open Project."
                .into(),
        );
    }
    Ok(listing)
}

#[tauri::command]
pub async fn forget_saved_project(app: AppHandle, path: String) -> Result<(), String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || update_approval(&directory, path, false))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn select_project(
    app: AppHandle,
    saved_project: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?;
        if let Some(path) = saved_project {
            require_approved_project(&directory, &path)?;
            return Ok(Some(path));
        }
        let Some(selection) = app.dialog().file().blocking_pick_folder() else {
            return Ok(None);
        };
        let path = selection.into_path().map_err(|error| error.to_string())?;
        let project = agentrance_project::project_directory(&path)?;
        update_approval(&directory, project.clone(), true)?;
        Ok(Some(project))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn create_workspace_folder(
    app: AppHandle,
    name: String,
) -> Result<Option<String>, String> {
    if name.contains('/') {
        return Err("Enter a folder name rather than a path.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(selection) = app
            .dialog()
            .file()
            .set_title("Choose a parent folder for the new project")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let parent = selection.into_path().map_err(|error| error.to_string())?;
        let root = agentrance_project::project_directory(&parent)?;
        crate::file::create_entry(&root, &name, true)?;
        let project = agentrance_project::project_directory(&Path::new(&root).join(name))?;
        let directory = app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?;
        update_approval(&directory, project.clone(), true).map_err(|error| {
            format!("The folder was created at {project}, but approval could not be saved: {error}")
        })?;
        Ok(Some(project))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn open_project(
    app: AppHandle,
    project: State<'_, OpenProject>,
    saved_project: String,
) -> Result<ProjectDirectory, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    let listing =
        tauri::async_runtime::spawn_blocking(move || reopen_project(&directory, &saved_project))
            .await
            .map_err(|error| error.to_string())??;
    *project.0.lock().map_err(|error| error.to_string())? = Some(listing.project.clone());
    Ok(listing)
}

#[tauri::command]
pub async fn list_project_folder(
    project: State<'_, OpenProject>,
    directory: String,
) -> Result<ProjectDirectory, String> {
    let root = project.root()?;

    tauri::async_runtime::spawn_blocking(move || {
        list_directory(&root, &directory, false, SCAN_LIMIT)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn confirm_workspace_switch(app: AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .message("Switching projects closes this project’s live sessions and discards unsent chat drafts. Saved files and chat history remain available.")
            .title("Switch project?")
            .buttons(MessageDialogButtons::OkCancelCustom("Switch Project".into(), "Keep Open".into()))
            .blocking_show()
    }).await.map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopening_requires_a_recorded_project() {
        let data = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let path = agentrance_project::project_directory(project.path()).unwrap();
        assert!(reopen_project(data.path(), &path).is_err());
        update_approval(data.path(), path.clone(), true).unwrap();
        assert_eq!(reopen_project(data.path(), &path).unwrap().project, path);
        update_approval(data.path(), path.clone(), false).unwrap();
        assert!(reopen_project(data.path(), &path).is_err());
    }
}
