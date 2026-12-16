use serde::Serialize;
use std::{
    fs,
    path::{Component, Path, PathBuf},
};

pub fn project_directory(path: &Path) -> Result<String, String> {
    if !path.is_absolute() || !path.is_dir() {
        return Err(
            "Choose an existing absolute project folder; the selected folder is missing or invalid"
                .into(),
        );
    }
    // dunce preserves verbatim paths when necessary, normalizing them only when safe.
    dunce::canonicalize(path)
        .map_err(|e| format!("Cannot access project directory '{}': {e}", path.display()))?
        .into_os_string()
        .into_string()
        .map_err(|_| "The project path is not valid Unicode".into())
}

pub fn project_path(project: &str, relative: &str) -> Result<(PathBuf, PathBuf), String> {
    let relative = Path::new(relative);
    if !relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("Choose a path inside the project.".into());
    }
    let root = PathBuf::from(project_directory(Path::new(project))?);
    let path = dunce::canonicalize(root.join(relative))
        .map_err(|error| format!("Could not locate the project path: {error}"))?;
    if !path.starts_with(&root) {
        return Err("The path points outside the project.".into());
    }
    Ok((root, path))
}

#[derive(Serialize)]
pub struct DirectoryEntry {
    pub name: String,
    pub directory: bool,
}

#[derive(Serialize)]
pub struct ProjectDirectory {
    pub project: String,
    pub entries: Vec<DirectoryEntry>,
    pub partial: bool,
}

pub fn list_directory(
    project: &str,
    directory: &str,
    show_hidden: bool,
    scan_limit: usize,
) -> Result<ProjectDirectory, String> {
    let (root, folder) = project_path(project, directory)?;
    let contents = fs::read_dir(folder).map_err(|e| format!("Could not open the folder: {e}"))?;
    let mut entries = Vec::new();
    let mut partial = false;
    for (index, entry) in contents.enumerate() {
        if index >= scan_limit {
            partial = true;
            break;
        }
        let entry = entry.map_err(|e| format!("Could not list the folder: {e}"))?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.eq_ignore_ascii_case(".git") || (!show_hidden && name.starts_with('.')) {
            continue;
        }
        #[cfg(windows)]
        if !show_hidden {
            use std::os::windows::fs::MetadataExt;
            const FILE_ATTRIBUTE_HIDDEN: u32 = 0x02;
            if entry
                .metadata()
                .is_ok_and(|metadata| metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
            {
                continue;
            }
        }
        let kind = entry
            .file_type()
            .map_err(|e| format!("Could not inspect a folder entry: {e}"))?;
        if kind.is_dir() || kind.is_file() {
            entries.push(DirectoryEntry {
                name,
                directory: kind.is_dir(),
            });
        }
    }
    entries.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(ProjectDirectory {
        project: root.to_string_lossy().into_owned(),
        entries,
        partial,
    })
}
