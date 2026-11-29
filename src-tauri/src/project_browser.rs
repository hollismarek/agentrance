use crate::{
    project_brief::{Git, GIT_TIMEOUT},
    project_file::project_path,
};
use serde::Serialize;
use std::{collections::HashSet, fs, path::Path};

const ENTRY_LIMIT: usize = 4_000;
const SCAN_LIMIT: usize = 8_000;

#[derive(Serialize)]
pub struct DirectoryEntry {
    name: String,
    directory: bool,
}

#[derive(Serialize)]
pub struct ProjectDirectory {
    project: String,
    entries: Vec<DirectoryEntry>,
    partial: bool,
}

fn list_directory(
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

async fn hide_ignored(result: &mut ProjectDirectory, directory: &str) -> Result<(), String> {
    let Ok(git) = Git::new(&result.project) else {
        return Ok(());
    };
    let (status, inside) = git.run(&["rev-parse", "--is-inside-work-tree"], 16).await?;
    if status != 0 || inside.trim() != "true" {
        return Ok(());
    }
    let prefix = Path::new(directory)
        .components()
        .map(|part| part.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/");
    let mut paths = Vec::new();
    for entry in &result.entries {
        // Leading ./ keeps names starting with a colon out of pathspec parsing.
        paths.extend_from_slice(b"./");
        if !prefix.is_empty() {
            paths.extend_from_slice(prefix.as_bytes());
            paths.push(b'/');
        }
        paths.extend_from_slice(entry.name.as_bytes());
        paths.push(0);
    }
    let (status, ignored) = git
        .run_with_input(
            &["check-ignore", "-z", "--stdin"],
            paths.len(),
            Some(&paths),
        )
        .await?;
    if status != 0 && status != 1 {
        return Err("Git could not check ignored paths. Enable Show hidden and ignored to browse this folder.".into());
    }
    let ignored: HashSet<_> = ignored
        .split_terminator('\0')
        .map(|path| path.rsplit('/').next().unwrap_or(path))
        .collect();
    result
        .entries
        .retain(|entry| !ignored.contains(entry.name.as_str()));
    Ok(())
}

#[tauri::command]
pub async fn list_project_directory(
    project: String,
    directory: String,
    show_hidden: bool,
) -> Result<ProjectDirectory, String> {
    let listed_directory = directory.clone();
    let mut result = tauri::async_runtime::spawn_blocking(move || {
        list_directory(&project, &listed_directory, show_hidden, SCAN_LIMIT)
    })
    .await
    .map_err(|e| format!("Could not list the project folder: {e}"))??;
    if !show_hidden && !result.entries.is_empty() {
        tokio::time::timeout(GIT_TIMEOUT, hide_ignored(&mut result, &directory))
            .await
            .map_err(|_| "Git took too long to check ignored paths")??;
    }
    if result.entries.len() > ENTRY_LIMIT {
        result.entries.truncate(ENTRY_LIMIT);
        result.partial = true;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn scan_returns_results_seen_before_its_limit() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("first.txt"), "content").unwrap();
        fs::write(temp.path().join("second.txt"), "content").unwrap();
        let listing = list_directory(temp.path().to_str().unwrap(), "", false, 1).unwrap();
        assert!(listing.partial);
        assert_eq!(listing.entries.len(), 1);
    }

    #[tokio::test]
    async fn browses_one_folder_and_respects_git_ignores_and_containment() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir(root.join("build")).unwrap();
        fs::write(root.join("build/artifact"), "ignored").unwrap();
        fs::write(root.join("src/notes.tmp"), "nested ignore").unwrap();
        fs::write(root.join("tracked.tmp"), "tracked").unwrap();
        fs::write(root.join(".secret"), "hidden").unwrap();
        let git = |args: &[&str]| {
            let status = Command::new("git")
                .current_dir(&root)
                .args(args)
                .status()
                .unwrap();
            assert!(status.success());
        };
        git(&["init", "-q"]);
        git(&["add", "tracked.tmp"]);
        fs::write(root.join(".gitignore"), "build/\n*.tmp\n").unwrap();
        fs::write(root.join("src/lib.rs"), "fn main() {}").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(temp.path(), root.join("external")).unwrap();

        let project = root.to_string_lossy().into_owned();
        let names = |listing: ProjectDirectory| {
            listing
                .entries
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>()
        };
        let root_entries = list_project_directory(project.clone(), "".into(), false)
            .await
            .unwrap();
        assert_eq!(names(root_entries), ["src", "tracked.tmp"]);
        let source_entries = list_project_directory(project.clone(), "src".into(), false)
            .await
            .unwrap();
        assert_eq!(names(source_entries), ["lib.rs"]);
        let all = list_project_directory(project.clone(), "".into(), true)
            .await
            .unwrap();
        assert_eq!(
            names(all),
            ["build", "src", ".gitignore", ".secret", "tracked.tmp"]
        );
        assert!(list_project_directory(project.clone(), "../".into(), false)
            .await
            .is_err());
        #[cfg(unix)]
        assert!(list_project_directory(project, "external".into(), false)
            .await
            .is_err());
    }
}
