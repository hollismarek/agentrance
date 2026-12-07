use crate::project_brief::{Git, GIT_TIMEOUT};
use serde::{Deserialize, Serialize};
use std::{
    path::{Component, Path},
    time::Duration,
};

const FILE_LIST_LIMIT: usize = 64 * 1024;
const PATCH_LIMIT: usize = 256 * 1024;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Staged,
    Unstaged,
    Commit,
    Baseline,
}

#[derive(Serialize)]
struct ChangedFile {
    status: String,
    path: String,
}

#[derive(Serialize)]
pub struct DiffFiles {
    cwd: String,
    commit: Option<String>,
    repository: String,
    untracked: Vec<String>,
    #[serde(rename = "untrackedError", skip_serializing_if = "Option::is_none")]
    untracked_error: Option<String>,
    files: Vec<ChangedFile>,
}

#[derive(Serialize)]
pub struct ReviewBaseline {
    repository: String,
    commit: String,
    subject: String,
}

async fn repository_root(git: &Git) -> Result<String, String> {
    let root = git
        .read(&["rev-parse", "--show-toplevel"], 64 * 1024)
        .await?;
    crate::platform::project_directory(Path::new(root.strip_suffix('\n').unwrap_or(&root)))
}

#[tauri::command]
pub async fn resolve_git_review_baseline(
    path: String,
    revision: String,
) -> Result<ReviewBaseline, String> {
    tokio::time::timeout(GIT_TIMEOUT, async {
        let git = Git::open(&path).await?;
        let repository = repository_root(&git).await?;
        let commit = resolve_commit(&git, Some(&revision)).await?;
        let subject = git
            .read(
                &[
                    "show",
                    "-s",
                    "--no-show-signature",
                    "--format=%s",
                    &commit,
                    "--",
                ],
                64 * 1024,
            )
            .await?;
        Ok(ReviewBaseline {
            repository,
            commit,
            subject: subject.trim_end().chars().take(240).collect(),
        })
    })
    .await
    .map_err(|_| "Git took too long to resolve the review baseline")?
}

#[derive(Serialize)]
pub struct RecentCommit {
    commit: String,
    date: String,
    subject: String,
}

#[tauri::command]
pub async fn git_recent_review_commits(path: String) -> Result<Vec<RecentCommit>, String> {
    tokio::time::timeout(GIT_TIMEOUT, async {
        let git = Git::new(&path)?;
        let raw = git
            .read(
                &[
                    "log",
                    "-z",
                    "--max-count=20",
                    "--no-show-signature",
                    "--format=%H%x00%as%x00%s",
                    "HEAD",
                    "--",
                ],
                64 * 1024,
            )
            .await?;
        let mut fields = raw.split_terminator('\0');
        let mut commits = Vec::new();
        while let Some(commit) = fields.next() {
            let date = fields
                .next()
                .ok_or("Git returned an incomplete commit list.")?;
            let subject = fields
                .next()
                .ok_or("Git returned an incomplete commit list.")?;
            if !is_commit_hash(commit) {
                return Err("Git returned an invalid commit ID.".into());
            }
            commits.push(RecentCommit {
                commit: commit.into(),
                date: date.into(),
                subject: subject.chars().take(120).collect(),
            });
        }
        Ok(commits)
    })
    .await
    .map_err(|_| "Git took too long to list recent commits.")?
}

fn is_commit_hash(hash: &str) -> bool {
    matches!(hash.len(), 40 | 64) && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

async fn resolve_commit(git: &Git, revision: Option<&str>) -> Result<String, String> {
    let revision = revision
        .map(str::trim)
        .filter(|revision| !revision.is_empty())
        .unwrap_or("HEAD");
    if revision.len() > 1024 || revision.contains('\0') {
        return Err("Enter a valid Git commit or ref".into());
    }
    let object = format!("{revision}^{{commit}}");
    let (code, hash) = git
        .run(&["rev-parse", "--verify", "--end-of-options", &object], 128)
        .await?;
    let hash = hash.trim();
    if code != 0 || !is_commit_hash(hash) {
        return Err("Git could not resolve that commit or ref in the selected project.".into());
    }
    Ok(hash.into())
}

async fn diff(
    git: &Git,
    source: Source,
    commit: Option<&str>,
    file: Option<&str>,
    limit: usize,
) -> Result<String, String> {
    let mut args = match source {
        Source::Staged => vec!["diff", "--cached"],
        Source::Unstaged | Source::Baseline => vec!["diff"],
        Source::Commit => vec!["show", "--format=", "--diff-merges=first-parent"],
    };
    // Literal paths and separate arguments keep file names and refs out of Git
    // option parsing. Renames appear as a deletion and an addition.
    args.extend([
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--relative",
        "--no-renames",
        "--ignore-submodules=all",
    ]);
    args.extend(if file.is_some() {
        ["--patch", "--unified=3"]
    } else {
        ["--name-status", "-z"]
    });
    if let Some(commit) = commit {
        args.push(commit);
    }
    args.extend(["--", file.unwrap_or(".")]);
    git.read(&args, limit).await
}

#[tauri::command]
pub async fn git_diff_files(
    path: String,
    source: Source,
    revision: Option<String>,
) -> Result<DiffFiles, String> {
    let (git, mut report) = tokio::time::timeout(GIT_TIMEOUT, async {
        let git = Git::open(&path).await?;
        let repository = repository_root(&git).await?;
        let git = if matches!(source, Source::Baseline) && git.cwd != repository {
            Git::open(&repository).await?
        } else {
            git
        };
        let commit = match source {
            Source::Commit => Some(resolve_commit(&git, revision.as_deref()).await?),
            Source::Baseline => {
                let hash = revision
                    .as_deref()
                    .filter(|hash| is_commit_hash(hash))
                    .ok_or("Pin a review baseline before loading this diff.")?;
                Some(resolve_commit(&git, Some(hash)).await?)
            }

            _ => None,
        };
        let raw = diff(&git, source, commit.as_deref(), None, FILE_LIST_LIMIT).await?;
        if !raw.is_empty() && !raw.ends_with('\0') {
            return Err("Git returned an incomplete file list".into());
        }
        let mut fields = raw.split_terminator('\0');
        let mut files = Vec::new();
        while let Some(status) = fields.next() {
            let path = fields
                .next()
                .ok_or("Git returned an incomplete file list")?;
            files.push(ChangedFile {
                status: status.into(),
                path: path.into(),
            });
        }
        let report = DiffFiles {
            cwd: git.cwd.clone(),
            commit,
            repository,
            untracked: Vec::new(),
            untracked_error: None,
            files,
        };
        Ok::<_, String>((git, report))
    })
    .await
    .map_err(|_| "Git took too long to list changed files")??;

    if matches!(source, Source::Baseline) {
        let listing = tokio::time::timeout(
            Duration::from_secs(2),
            git.read(
                &[
                    "ls-files",
                    "--others",
                    "--exclude-standard",
                    "-z",
                    "--",
                    ".",
                ],
                FILE_LIST_LIMIT,
            ),
        )
        .await;
        match listing {
            Ok(Ok(raw)) => {
                report.untracked = raw.split_terminator('\0').map(str::to_owned).collect()
            }
            Ok(Err(error)) => {
                report.untracked_error = Some(format!("Could not list untracked files. {error}"))
            }
            Err(_) => {
                report.untracked_error = Some("Git took too long to list untracked files.".into())
            }
        }
    }
    Ok(report)
}

#[tauri::command]
pub async fn git_diff_file(
    path: String,
    source: Source,
    commit: Option<String>,
    file: String,
) -> Result<String, String> {
    let path_components = Path::new(&file).components();
    if file.is_empty()
        || file.contains('\0')
        || !path_components
            .clone()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("Select a file inside the project".into());
    }
    tokio::time::timeout(GIT_TIMEOUT, async {
        let git = Git::open(&path).await?;
        let commit = match source {
            Source::Commit | Source::Baseline => {
                let hash = commit
                    .as_deref()
                    .ok_or("Load a commit before opening a file")?;
                if !is_commit_hash(hash) {
                    return Err("Load a commit before opening a file".into());
                }
                Some(hash)
            }
            _ => None,
        };
        diff(&git, source, commit, Some(&file), PATCH_LIMIT).await
    })
    .await
    .map_err(|_| "Git took too long to load that file’s diff")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, process::Command};

    #[tokio::test]
    async fn lists_and_reads_separate_worktree_and_pinned_commit_diffs() {
        let repo = tempfile::tempdir().unwrap();
        let git = |args: &[&str]| {
            let output = Command::new("git")
                .current_dir(repo.path())
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success(), "Git {args:?}: {:?}", output.stderr);
        };
        let commit = |message| {
            git(&[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgSign=false",
                "commit",
                "-m",
                message,
            ])
        };
        git(&["init"]);
        let folder = repo.path().join("project");
        fs::create_dir(&folder).unwrap();
        let file = "a [literal].txt";
        let target = folder.join(file);
        fs::write(&target, "first\n").unwrap();
        fs::write(repo.path().join("outside.txt"), "outside\n").unwrap();
        git(&["add", "."]);
        commit("Initial");
        let path = folder.to_string_lossy().into_owned();
        let pinned = git_diff_files(path.clone(), Source::Commit, None)
            .await
            .unwrap();
        assert_eq!(pinned.files.len(), 1);
        assert_eq!(pinned.files[0].path, file);
        assert_eq!(pinned.files[0].status, "A");
        let reader = Git::open(&path).await.unwrap();
        let oversized = diff(&reader, Source::Commit, pinned.commit.as_deref(), None, 4).await;
        assert!(oversized.unwrap_err().contains("size limit"));

        fs::write(&target, "second\n").unwrap();
        git(&["add", "."]);
        commit("Second");
        fs::write(&target, "staged\n").unwrap();
        git(&["add", "."]);
        fs::write(&target, "unstaged\n").unwrap();
        fs::write(folder.join("untracked.txt"), "ignored in diff").unwrap();

        let recent = git_recent_review_commits(path.clone()).await.unwrap();
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].subject, "Second");
        assert_eq!(recent[1].subject, "Initial");
        assert_eq!(Some(&recent[1].commit), pinned.commit.as_ref());
        let baseline = resolve_git_review_baseline(path.clone(), "HEAD~1".into())
            .await
            .unwrap();
        assert_eq!(baseline.subject, "Initial");
        assert_eq!(Some(&baseline.commit), pinned.commit.as_ref());
        fs::write(repo.path().join("outside.txt"), "repository-wide change\n").unwrap();
        fs::write(folder.join("staged-new.txt"), "staged addition\n").unwrap();
        git(&["add", "project/staged-new.txt"]);
        let changes = git_diff_files(
            path.clone(),
            Source::Baseline,
            Some(baseline.commit.clone()),
        )
        .await
        .unwrap();
        assert_eq!(changes.cwd, baseline.repository);
        assert_eq!(changes.untracked, ["project/untracked.txt"]);
        for expected in [
            "outside.txt",
            "project/staged-new.txt",
            "project/a [literal].txt",
        ] {
            assert!(
                changes.files.iter().any(|entry| entry.path == expected),
                "{expected}"
            );
        }
        assert_eq!(changes.untracked_error, None);
        for index in 0..640 {
            fs::write(
                folder.join(format!("untracked-{index}-{}.txt", "x".repeat(100))),
                "",
            )
            .unwrap();
        }
        let limited = git_diff_files(
            path.clone(),
            Source::Baseline,
            Some(baseline.commit.clone()),
        )
        .await
        .unwrap();
        assert_eq!(limited.files.len(), changes.files.len());
        assert!(limited.untracked.is_empty());
        assert!(limited.untracked_error.unwrap().contains("size limit"));
        let net = git_diff_file(
            changes.cwd,
            Source::Baseline,
            changes.commit,
            format!("project/{file}"),
        )
        .await
        .unwrap();
        assert!(net.contains("-first"));
        assert!(net.contains("+unstaged"));
        assert!(!net.contains("+second"));
        assert!(!net.contains("+staged"));
        git(&["reset", "HEAD", "--", "project/staged-new.txt"]);

        let patch = git_diff_file(path.clone(), Source::Commit, pinned.commit, file.into())
            .await
            .unwrap();
        assert!(patch.contains("+first"));
        assert!(!patch.contains("second"));
        for (source, change) in [(Source::Staged, "+staged"), (Source::Unstaged, "+unstaged")] {
            let files = git_diff_files(path.clone(), source, None)
                .await
                .unwrap()
                .files;
            assert_eq!(files.len(), 1);
            assert_eq!(files[0].path, file);
            assert_eq!(files[0].status, "M");
            let patch = git_diff_file(path.clone(), source, None, file.into())
                .await
                .unwrap();
            assert!(patch.contains(change));
        }
        assert!(git_diff_file(
            path.clone(),
            Source::Unstaged,
            None,
            "../outside.txt".into()
        )
        .await
        .is_err());
        assert!(git_diff_files(path, Source::Commit, Some("--help".into()))
            .await
            .is_err());
    }
}
