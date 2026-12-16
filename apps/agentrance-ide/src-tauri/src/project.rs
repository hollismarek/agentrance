use agentrance_project::{list_directory, ProjectDirectory};
use std::sync::Mutex;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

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

#[tauri::command]
pub async fn open_project(
    app: AppHandle,
    project: State<'_, OpenProject>,
) -> Result<Option<ProjectDirectory>, String> {
    let listing = tauri::async_runtime::spawn_blocking(move || {
        let Some(selection) = app.dialog().file().blocking_pick_folder() else {
            return Ok::<_, String>(None);
        };
        let path = selection.into_path().map_err(|error| error.to_string())?;
        let path = path
            .to_str()
            .ok_or("The project path is not valid Unicode")?;
        list_directory(path, "", false, SCAN_LIMIT).map(Some)
    })
    .await
    .map_err(|error| error.to_string())??;

    if let Some(listing) = &listing {
        *project.0.lock().map_err(|error| error.to_string())? = Some(listing.project.clone());
    }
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
