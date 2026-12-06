use crate::{
    project_brief::{Git, GIT_TIMEOUT},
    project_file::{previews_as_image, project_path, MAX_TEXT_BYTES},
};
use regex::{Regex, RegexBuilder};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
    time::{Duration, Instant},
};
use walkdir::WalkDir;

const ENTRY_LIMIT: usize = 25_000;
const RESULT_LIMIT: usize = 500;
const BYTE_LIMIT: usize = 96 * 1024 * 1024;

#[derive(Serialize)]
struct Hit {
    path: String,
    line: usize,
    excerpt: String,
}

#[derive(Default, Serialize)]
pub struct SearchResult {
    hits: Vec<Hit>,
    limited: bool,
}

fn visible(path: &Path, show_hidden: bool) -> bool {
    path.components().all(|part| match part {
        Component::Normal(part) => part.to_str().is_some_and(|name| {
            !name.eq_ignore_ascii_case(".git") && (show_hidden || !name.starts_with('.'))
        }),
        _ => false,
    })
}

async fn git_paths(project: &str) -> Result<Option<Vec<PathBuf>>, String> {
    let Ok(git) = Git::new(project) else {
        return Ok(None);
    };
    tokio::time::timeout(GIT_TIMEOUT, async {
        let (status, inside) = git.run(&["rev-parse", "--is-inside-work-tree"], 16).await?;
        if status != 0 || inside.trim() != "true" {
            return Ok(None);
        }
        let (status, paths) = git
            .run(
                &[
                    "ls-files",
                    "-z",
                    "--cached",
                    "--others",
                    "--exclude-standard",
                    "--",
                    ".",
                ],
                8 * 1024 * 1024,
            )
            .await?;
        if status != 0 {
            return Err("Git could not list searchable project files.".into());
        }
        Ok(Some(
            paths.split_terminator('\0').map(PathBuf::from).collect(),
        ))
    })
    .await
    .map_err(|_| "Git took too long to list searchable project files.")?
}

fn excerpt(line: &str, start: usize) -> String {
    let begin = line[..start]
        .char_indices()
        .rev()
        .nth(64)
        .map_or(0, |(index, _)| index);
    let mut chars = line[begin..].chars();
    let mut excerpt: String = chars.by_ref().take(250).collect();
    if begin > 0 {
        excerpt.insert(0, '…');
    }
    if chars.next().is_some() {
        excerpt.push('…');
    }
    excerpt
}

fn search_paths(
    root: &Path,
    paths: impl Iterator<Item = Option<PathBuf>>,
    pattern: &Regex,
    show_hidden: bool,
) -> SearchResult {
    let mut result = SearchResult::default();
    let mut read = 0;
    let mut seen = HashSet::new();
    let started = Instant::now();
    for (index, relative) in paths.enumerate() {
        if index >= ENTRY_LIMIT || started.elapsed() >= Duration::from_secs(5) {
            result.limited = true;
            break;
        }
        let Some(relative) = relative else { continue };
        if !visible(&relative, show_hidden)
            || previews_as_image(&relative)
            || !seen.insert(relative.clone())
        {
            continue;
        }
        let path = root.join(&relative);
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        #[cfg(windows)]
        if !show_hidden {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x02 != 0 {
                continue;
            }
        }
        if metadata.len() > MAX_TEXT_BYTES as u64 {
            result.limited = true;
            continue;
        }
        let Ok(path) = dunce::canonicalize(path) else {
            continue;
        };
        if !path.starts_with(root) {
            continue;
        }
        let mut bytes = Vec::new();
        let limit = MAX_TEXT_BYTES.min(BYTE_LIMIT - read);
        let Ok(count) =
            File::open(path).and_then(|file| file.take((limit + 1) as u64).read_to_end(&mut bytes))
        else {
            continue;
        };
        if count > limit {
            result.limited = true;
            if limit < MAX_TEXT_BYTES {
                break;
            }
            continue;
        }
        read += count;
        if bytes.contains(&0) {
            continue;
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        let path = relative
            .iter()
            .map(|part| part.to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        for (index, line) in text.lines().enumerate() {
            if let Some(matched) = pattern.find(line) {
                if result.hits.len() == RESULT_LIMIT {
                    result.limited = true;
                    return result;
                }
                result.hits.push(Hit {
                    path: path.clone(),
                    line: index + 1,
                    excerpt: excerpt(line, matched.start()),
                });
            }
        }
    }
    result
}

#[tauri::command]
pub async fn search_project_files(
    project: String,
    query: String,
    show_hidden: bool,
) -> Result<SearchResult, String> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 200 || query.contains(['\n', '\r']) {
        return Err("Enter a single line of search text up to 200 characters.".into());
    }
    let pattern = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|e| e.to_string())?;
    let (root, _) = project_path(&project, "")?;
    let paths = if show_hidden {
        None
    } else {
        git_paths(&project).await?
    };
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(paths) = paths {
            return search_paths(&root, paths.into_iter().map(Some), &pattern, show_hidden);
        }
        let paths = WalkDir::new(&root)
            .min_depth(1)
            .into_iter()
            .filter_entry(|entry| {
                entry
                    .path()
                    .strip_prefix(&root)
                    .is_ok_and(|path| visible(path, show_hidden))
            })
            .map(|entry| {
                entry
                    .ok()
                    .and_then(|entry| entry.path().strip_prefix(&root).ok().map(Path::to_owned))
            });
        search_paths(&root, paths, &pattern, show_hidden)
    })
    .await
    .map_err(|e| format!("Could not search the project: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn project_search_finds_literal_text_past_line_5000_and_honors_git_ignores() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        assert!(std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(root)
            .status()
            .unwrap()
            .success());
        fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
        fs::write(
            root.join("source.cs"),
            format!("line\n{}VaLuE.[1]\n", "line\n".repeat(6_000)),
        )
        .unwrap();
        fs::write(root.join("ignored.txt"), "value.[1]\n").unwrap();
        fs::write(root.join(".hidden"), "value.[1]\n").unwrap();
        fs::write(root.join("binary"), b"value.[1]\0").unwrap();
        fs::write(root.join("image.svg"), "<svg><!-- value.[1] --></svg>").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("ignored.txt"), root.join("symlink")).unwrap();

        let project = root.to_str().unwrap().to_owned();
        let result = search_project_files(project.clone(), "value.[1]".into(), false)
            .await
            .unwrap();
        assert!(!result.limited);
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].path, "source.cs");
        assert_eq!(result.hits[0].line, 6_002);
        assert_eq!(result.hits[0].excerpt, "VaLuE.[1]");

        let included = search_project_files(project, "value.[1]".into(), true)
            .await
            .unwrap();
        assert_eq!(included.hits.len(), 3);
    }
}
