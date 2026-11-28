use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_BYTES: usize = 256 * 1024;
const MAX_LINES: usize = 5_000;

pub(crate) fn project_path(project: &str, relative: &str) -> Result<(PathBuf, PathBuf), String> {
    let relative = Path::new(relative);
    if !relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("Choose a path inside the project.".into());
    }
    let root = PathBuf::from(crate::platform::project_directory(Path::new(project))?);
    let path = dunce::canonicalize(root.join(relative))
        .map_err(|error| format!("Could not locate the project path: {error}"))?;
    if !path.starts_with(&root) {
        return Err("The path points outside the project.".into());
    }
    Ok((root, path))
}

fn working_file(project: &str, file: &str) -> Result<(PathBuf, fs::Metadata), String> {
    if file.is_empty() {
        return Err("Choose a file inside the project.".into());
    }
    let (_, path) = project_path(project, file)?;
    let metadata = fs::metadata(&path)
        .map_err(|error| format!("Could not inspect the working file: {error}"))?;
    if !metadata.is_file() {
        return Err("The selected path is not a regular file.".into());
    }
    Ok((path, metadata))
}

fn read_text(project: &str, file: &str) -> Result<String, String> {
    let (path, metadata) = working_file(project, file)?;
    if metadata.len() > MAX_BYTES as u64 {
        return Err("This file exceeds the 256 KiB viewer limit.".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    fs::File::open(path)
        .and_then(|file| file.take((MAX_BYTES + 1) as u64).read_to_end(&mut bytes))
        .map_err(|error| format!("Could not read the working file: {error}"))?;
    if bytes.len() > MAX_BYTES {
        return Err("This file exceeds the 256 KiB viewer limit.".into());
    }
    if bytes.contains(&0) {
        return Err("Binary files are unavailable in the code viewer.".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "The code viewer supports UTF-8 files.")?;
    if text.split('\n').take(MAX_LINES + 1).count() > MAX_LINES {
        return Err("This file exceeds the 5,000-line viewer limit.".into());
    }
    Ok(text)
}

#[tauri::command]
pub async fn working_file_available(project: String, file: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || working_file(&project, &file).is_ok())
        .await
        .map_err(|error| format!("Could not check the working file: {error}"))
}

#[tauri::command]
pub async fn read_project_file(project: String, file: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_text(&project, &file))
        .await
        .map_err(|error| format!("Could not read the working file: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewer_reads_only_bounded_text_inside_project() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        fs::create_dir(&root).unwrap();
        let project = root.to_str().unwrap();
        fs::write(root.join("source.cs"), "line 1\r\nline 2\r\n").unwrap();
        assert_eq!(
            read_text(project, "source.cs").unwrap(),
            "line 1\r\nline 2\r\n"
        );
        assert!(working_file(project, "source.cs").is_ok());
        assert!(working_file(project, "missing.cs").is_err());
        fs::write(temp.path().join("outside"), "private").unwrap();
        assert!(read_text(project, "../outside").is_err());
        assert!(read_text(project, temp.path().join("outside").to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path().join("outside"), root.join("link")).unwrap();
            assert!(read_text(project, "link").unwrap_err().contains("outside"));
        }
        for (name, bytes, expected) in [
            ("binary", vec![0], "Binary"),
            ("encoding", vec![255], "UTF-8"),
            ("large", vec![b'x'; MAX_BYTES + 1], "256 KiB"),
            ("lines", vec![b'\n'; MAX_LINES], "5,000-line"),
        ] {
            fs::write(root.join(name), bytes).unwrap();
            assert!(read_text(project, name).unwrap_err().contains(expected));
        }
    }
}
