use crate::project::OpenProject;
use regex::RegexBuilder;
use serde::Serialize;
use std::{
    collections::HashSet,
    fs::File,
    io::Read,
    path::Path,
    time::{Duration, Instant},
};
use tauri::State;
use walkdir::WalkDir;

const MAX_RESULTS: usize = 300;
const FILE_BYTES: u64 = 8 * 1024 * 1024;
const SCAN_BYTES: usize = 128 * 1024 * 1024;

#[derive(Serialize)]
struct FileMatch {
    path: String,
    line: usize,
    column: usize,
    length: usize,
    preview: String,
}

#[derive(Default, Serialize)]
pub struct SearchResults {
    matches: Vec<FileMatch>,
    partial: bool,
}

#[tauri::command]
pub async fn search_project(
    project: State<'_, OpenProject>,
    expected_project: String,
    query: String,
    open_paths: HashSet<String>,
) -> Result<SearchResults, String> {
    if project.root()? != expected_project {
        return Err("The project changed before search could start.".into());
    }
    tauri::async_runtime::spawn_blocking(move || search(&expected_project, &query, &open_paths))
        .await
        .map_err(|error| error.to_string())?
}

fn search(root: &str, query: &str, open_paths: &HashSet<String>) -> Result<SearchResults, String> {
    let mut results = SearchResults::default();
    if query.trim().is_empty() || query.len() > 1024 || query.contains(['\r', '\n']) {
        return Err("Enter a single-line search of up to 1024 UTF-8 bytes.".into());
    }
    if agentrance_project::project_directory(Path::new(root))?.as_str() != root {
        return Err("The selected project folder has changed.".into());
    }
    let matcher = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|error| error.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut visited_bytes = 0;
    let walker = WalkDir::new(root)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0
                || !entry.file_type().is_dir()
                || !matches!(
                    entry.file_name().to_str(),
                    Some(".git" | "node_modules" | "target")
                )
        });

    for (index, entry) in walker.enumerate() {
        if index >= 25_000 || visited_bytes >= SCAN_BYTES || Instant::now() >= deadline {
            results.partial = true;
            break;
        }
        let Ok(entry) = entry else {
            results.partial = true;
            continue;
        };
        if !entry.file_type().is_file() || entry.file_name() == ".git" {
            continue;
        }
        let path = entry.path().strip_prefix(root).unwrap_or(entry.path());
        let Some(path) = path.to_str() else { continue };
        let path = path.replace(std::path::MAIN_SEPARATOR, "/");
        if open_paths.contains(&path) {
            continue;
        }
        let Ok((_, resolved)) = agentrance_project::project_path(root, &path) else {
            results.partial = true;
            continue;
        };
        let Ok(file) = File::open(resolved) else {
            results.partial = true;
            continue;
        };
        let mut bytes = Vec::new();
        if file.take(FILE_BYTES + 1).read_to_end(&mut bytes).is_err() {
            results.partial = true;
            continue;
        }
        visited_bytes += bytes.len();
        if bytes.contains(&0) {
            continue;
        }
        if bytes.len() as u64 > FILE_BYTES {
            results.partial = true;
            bytes.truncate(
                bytes[..FILE_BYTES as usize]
                    .iter()
                    .rposition(|&byte| byte == b'\n')
                    .map_or(0, |end| end + 1),
            );
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        for (line, text) in text.lines().enumerate() {
            for found in matcher.find_iter(text) {
                let start = text[..found.start()]
                    .char_indices()
                    .rev()
                    .nth(48)
                    .map_or(0, |(index, _)| index);
                results.matches.push(FileMatch {
                    path: path.clone(),
                    line: line + 1,
                    column: text[..found.start()].encode_utf16().count() + 1,
                    length: found.as_str().encode_utf16().count(),
                    preview: text[start..].chars().take(160).collect(),
                });
                if results.matches.len() >= MAX_RESULTS {
                    results.partial = true;
                    return Ok(results);
                }
            }
        }
    }
    results.matches.sort_by(|left, right| {
        (&left.path, left.line, left.column).cmp(&(&right.path, right.line, right.column))
    });
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn searches_literal_text_with_editor_coordinates_and_skips_excluded_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = agentrance_project::project_directory(temp.path()).unwrap();
        fs::write(
            temp.path().join("main.txt"),
            "hello\n😀 [Needle] and [needle]",
        )
        .unwrap();
        fs::write(temp.path().join("open.txt"), "[needle]").unwrap();
        fs::write(temp.path().join("binary"), b"[needle]\0").unwrap();
        fs::create_dir(temp.path().join("node_modules")).unwrap();
        fs::write(temp.path().join("node_modules/dependency"), "[needle]").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(temp.path().join("main.txt"), temp.path().join("link")).unwrap();

        let results = search(&root, "[needle]", &HashSet::from(["open.txt".into()])).unwrap();
        assert!(!results.partial);
        assert_eq!(results.matches.len(), 2);
        let first = &results.matches[0];
        assert_eq!(
            (&*first.path, first.line, first.column, first.length),
            ("main.txt", 2, 4, 8)
        );
    }
}
