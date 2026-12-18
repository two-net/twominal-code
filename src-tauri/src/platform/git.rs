//! Git through the `git` command line (SRS WB-9), so the user's own config,
//! hooks, credentials and signing apply. Commands run with the login shell's
//! environment, in English, and never wait on a terminal prompt. Each one is
//! reported to the calling window ("git-log") for the Git output channel.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Instant;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{Emitter, Runtime, WebviewWindow};

use super::child::quiet;
use super::env;
use super::error::{Error, Result};
use super::fs::blocking;
use super::paths::canonical;

/// Paths per command line, well under any OS limit.
const PATHS_PER_RUN: usize = 200;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFound {
    pub path: String,
    pub version: String,
}

/// One `git` run.
pub(super) struct Git<'a> {
    pub git: &'a str,
    pub cwd: &'a Path,
    pub log: &'a dyn Fn(String),
}

pub(super) struct Output {
    pub stdout: Vec<u8>,
}

impl Git<'_> {
    pub fn run(&self, args: &[&str]) -> Result<Output> {
        self.run_with(args, None, &[])
    }

    pub fn run_with(
        &self,
        args: &[&str],
        stdin: Option<&[u8]>,
        extra_env: &[(&str, &str)],
    ) -> Result<Output> {
        let started = Instant::now();
        let mut command = quiet(self.git);
        command
            .args(args)
            .current_dir(self.cwd)
            .envs(env::login_env())
            // English messages, and no prompts nobody can answer.
            .env("LC_ALL", "en_US.UTF-8")
            .env("LANG", "en_US.UTF-8")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env_remove("GIT_ASKPASS")
            .stdin(if stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (key, value) in extra_env {
            command.env(key, value);
        }
        let mut child = command
            .spawn()
            .map_err(|e| Error::new("EGIT", format!("cannot run git: {e}")))?;
        if let (Some(input), Some(mut pipe)) = (stdin, child.stdin.take()) {
            // A failed write shows up as git's own error.
            let _ = pipe.write_all(input);
        }
        let output = child.wait_with_output()?;
        let ms = started.elapsed().as_millis();
        let line = format!("> git {} [{ms}ms]", display_args(args));
        let stderr = String::from_utf8_lossy(&output.stderr)
            .trim_end()
            .to_owned();
        if stderr.is_empty() {
            (self.log)(line);
        } else {
            (self.log)(format!("{line}\n{stderr}"));
        }
        if !output.status.success() {
            let message = if stderr.is_empty() {
                String::from_utf8_lossy(&output.stdout).trim().to_owned()
            } else {
                stderr
            };
            return Err(Error::new("EGIT", message));
        }
        Ok(Output {
            stdout: output.stdout,
        })
    }

    pub fn text(&self, args: &[&str]) -> Result<String> {
        Ok(String::from_utf8_lossy(&self.run(args)?.stdout).into_owned())
    }

    fn has_head(&self) -> bool {
        self.run(&["rev-parse", "--verify", "-q", "HEAD"]).is_ok()
    }

    /// Runs `args -- paths` in batches.
    fn with_paths(&self, args: &[&str], paths: &[String]) -> Result<()> {
        for chunk in paths.chunks(PATHS_PER_RUN) {
            let mut all: Vec<&str> = args.to_vec();
            all.push("--");
            all.extend(chunk.iter().map(String::as_str));
            self.run(&all)?;
        }
        Ok(())
    }
}

/// The command line as the log shows it; long path lists are shortened.
fn display_args(args: &[&str]) -> String {
    let shown: Vec<&str> = args.iter().take(12).copied().collect();
    let mut line = shown.join(" ");
    if args.len() > shown.len() {
        line.push_str(&format!(" … ({} more)", args.len() - shown.len()));
    }
    line
}

/// Finds git: the first of `candidates` (the `git.path` setting) that runs,
/// else `git` on the login PATH.
fn find(candidates: &[String]) -> Option<GitFound> {
    let mut tried: Vec<PathBuf> = candidates.iter().filter_map(|c| env::which(c)).collect();
    if tried.is_empty() {
        tried.extend(env::which("git"));
    }
    tried.into_iter().find_map(|path| {
        // Without the command line tools, /usr/bin/git only offers to install them.
        if cfg!(target_os = "macos")
            && path == Path::new("/usr/bin/git")
            && !xcode_tools_installed()
        {
            return None;
        }
        let output = quiet(&path)
            .arg("--version")
            .stdin(Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())?;
        let version = String::from_utf8_lossy(&output.stdout)
            .trim()
            .trim_start_matches("git version ")
            .to_owned();
        Some(GitFound {
            path: path.to_string_lossy().into_owned(),
            version,
        })
    })
}

fn xcode_tools_installed() -> bool {
    quiet("/usr/bin/xcode-select")
        .arg("-p")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Head {
    /// The branch, or None when detached.
    pub branch: Option<String>,
    /// The commit, or None before the first commit.
    pub commit: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    /// Relative to the repository root, with forward slashes.
    pub path: String,
    /// Where a rename or copy came from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orig_path: Option<String>,
    /// The index's object id for the file, when it has one: it changes
    /// whenever the staged content does, even if the letters do not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_hash: Option<String>,
    /// Git's X and Y letters ("M.", ".D", "??", "UU", ...).
    pub xy: String,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub head: Head,
    pub files: Vec<FileStatus>,
    /// Ignored files and folders (folders end with "/").
    pub ignored: Vec<String>,
}

/// Parses `git status -z --porcelain=v2 --branch`.
pub fn parse_status(output: &[u8]) -> Status {
    let mut status = Status::default();
    let text = String::from_utf8_lossy(output);
    let mut records = text.split('\0').peekable();
    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        if let Some(header) = record.strip_prefix("# ") {
            let (key, value) = header.split_once(' ').unwrap_or((header, ""));
            match key {
                "branch.oid" if value != "(initial)" => status.head.commit = Some(value.to_owned()),
                "branch.head" if value != "(detached)" => {
                    status.head.branch = Some(value.to_owned())
                }
                "branch.upstream" => status.head.upstream = Some(value.to_owned()),
                "branch.ab" => {
                    for part in value.split(' ') {
                        if let Some(n) = part.strip_prefix('+') {
                            status.head.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix('-') {
                            status.head.behind = n.parse().unwrap_or(0);
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        let kind = record.as_bytes()[0];
        match kind {
            // 1 XY sub mH mI mW hH hI path
            b'1' => {
                let fields: Vec<&str> = record.splitn(9, ' ').collect();
                if let [_, xy, _, _, _, _, _, hi, path] = fields.as_slice() {
                    status.files.push(FileStatus {
                        path: (*path).to_owned(),
                        orig_path: None,
                        index_hash: Some((*hi).to_owned()),
                        xy: (*xy).to_owned(),
                    });
                }
            }
            // 2 XY sub mH mI mW hH hI Xscore path, then the original path
            b'2' => {
                let fields: Vec<&str> = record.splitn(10, ' ').collect();
                let orig = records.next().map(str::to_owned);
                if let [_, xy, _, _, _, _, _, hi, _, path] = fields.as_slice() {
                    status.files.push(FileStatus {
                        path: (*path).to_owned(),
                        orig_path: orig,
                        index_hash: Some((*hi).to_owned()),
                        xy: (*xy).to_owned(),
                    });
                }
            }
            // u XY sub m1 m2 m3 mW h1 h2 h3 path
            b'u' => {
                let fields: Vec<&str> = record.splitn(11, ' ').collect();
                if let [_, xy, .., path] = fields.as_slice() {
                    status.files.push(FileStatus {
                        path: (*path).to_owned(),
                        orig_path: None,
                        index_hash: None,
                        xy: (*xy).to_owned(),
                    });
                }
            }
            // With -uall git names each untracked file, so a folder here is a
            // repository of its own, such as a worktree or a clone, and is
            // left out, as VS Code does.
            b'?' if !record.ends_with('/') => status.files.push(FileStatus {
                path: record[2..].to_owned(),
                orig_path: None,
                index_hash: None,
                xy: "??".to_owned(),
            }),
            b'!' => status.ignored.push(record[2..].to_owned()),
            _ => {}
        }
    }
    status
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRef {
    /// "main", "origin/main", "v1.0".
    pub name: String,
    pub kind: RefKind,
    pub commit: String,
    pub current: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RefKind {
    Head,
    Remote,
    Tag,
}

fn parse_refs(text: &str) -> Vec<GitRef> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split('\0');
            let full = fields.next()?;
            let commit = fields.next().unwrap_or_default().to_owned();
            let current = fields.next() == Some("*");
            let (kind, name) = if let Some(name) = full.strip_prefix("refs/heads/") {
                (RefKind::Head, name)
            } else if let Some(name) = full.strip_prefix("refs/remotes/") {
                // origin/HEAD only points at another remote branch.
                if name.ends_with("/HEAD") {
                    return None;
                }
                (RefKind::Remote, name)
            } else {
                (RefKind::Tag, full.strip_prefix("refs/tags/")?)
            };
            Some(GitRef {
                name: name.to_owned(),
                kind,
                commit,
                current,
            })
        })
        .collect()
}

/// A commit that changed a file.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileCommit {
    pub hash: String,
    /// None for the first commit.
    pub parent: Option<String>,
    pub author: String,
    /// Milliseconds since 1970: when it was written, and when it was committed.
    pub authored: i64,
    pub committed: i64,
    pub message: String,
    /// What the file was called after it, relative to the root.
    pub path: String,
    /// What it was called before. None if the commit added the file.
    pub before: Option<String>,
    pub deleted: bool,
}

/// What `git log` prints for `HISTORY_FORMAT` with `--name-status -z`: after
/// each commit, what happened to the file. A merge says nothing of that.
const HISTORY_FORMAT: &str = "--format=%x01%H%x00%P%x00%an%x00%at%x00%ct%x00%B%x00";

fn parse_history(text: &str, path: &str) -> Vec<FileCommit> {
    let mut name = path.to_owned();
    text.split('\u{1}')
        .filter_map(|record| {
            let mut fields = record.splitn(7, '\0');
            let hash = fields.next().filter(|hash| !hash.is_empty())?.to_owned();
            let parent = fields.next()?.split(' ').next().unwrap_or_default();
            let author = fields.next()?.to_owned();
            let mut time = || fields.next()?.parse::<i64>().ok().map(|s| s * 1000);
            let (authored, committed) = (time()?, time()?);
            let message = fields.next()?.trim_end().to_owned();
            let mut change = fields
                .next()
                .unwrap_or_default()
                .split('\0')
                .map(|field| field.trim_start_matches('\n'))
                .filter(|field| !field.is_empty());
            let status = change.next().unwrap_or_default();
            let first = change.next().map(str::to_owned);
            // A new name comes after the old one.
            let path = change
                .next()
                .map(str::to_owned)
                .or_else(|| first.clone())
                .unwrap_or_else(|| name.clone());
            let before = match status.chars().next() {
                Some('A') => None,
                _ => first.or_else(|| Some(name.clone())),
            };
            name = before.clone().unwrap_or_else(|| path.clone());
            Some(FileCommit {
                hash,
                parent: (!parent.is_empty()).then(|| parent.to_owned()),
                author,
                authored,
                committed,
                message,
                path,
                before,
                deleted: status.starts_with('D'),
            })
        })
        .collect()
}

/// The repository's root as the caller names it: `path`'s own spelling
/// (through symlinks), not git's resolved one.
fn root_for(git: &Git, path: &Path) -> Result<Option<String>> {
    let Ok(out) = git.text(&["rev-parse", "--show-toplevel"]) else {
        return Ok(None);
    };
    let top = PathBuf::from(out.trim());
    let real = canonical(path).unwrap_or_else(|_| path.to_path_buf());
    let top_real = canonical(&top).unwrap_or(top.clone());
    let root = match real.strip_prefix(&top_real) {
        Ok(rel) => path
            .ancestors()
            .nth(rel.components().count())
            .map(Path::to_path_buf)
            .unwrap_or(top),
        Err(_) => top,
    };
    Ok(Some(root.to_string_lossy().into_owned()))
}

/// The repositories in the subfolders of `folder`, at most `depth` levels
/// down (-1: no limit), as VS Code's `git.autoRepositoryDetection` finds
/// them: folders named in `ignored`, `.git` and symlinks are not entered.
/// Only a folder with a `.git` of its own can be a repository that `folder`'s
/// is not, so git runs in those alone.
fn scan(
    git: &str,
    folder: &Path,
    depth: i64,
    ignored: &[String],
    log: &dyn Fn(String),
) -> Vec<String> {
    let skip = |name: &str| {
        name == ".git"
            || ignored.iter().any(|one| {
                if cfg!(target_os = "linux") {
                    one == name
                } else {
                    one.to_lowercase() == name.to_lowercase()
                }
            })
    };
    let mut found = Vec::new();
    let mut queue = std::collections::VecDeque::from([(folder.to_path_buf(), 0i64)]);
    while let Some((path, level)) = queue.pop_front() {
        if level > 0 && std::fs::symlink_metadata(path.join(".git")).is_ok() {
            let g = Git {
                git,
                cwd: &path,
                log,
            };
            if let Ok(Some(root)) = root_for(&g, &path) {
                if Path::new(&root).starts_with(folder) && !found.contains(&root) {
                    found.push(root);
                }
            }
        }
        if depth != -1 && level >= depth {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&path) else {
            continue;
        };
        let mut children: Vec<PathBuf> = entries
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .filter(|entry| !skip(&entry.file_name().to_string_lossy()))
            .map(|entry| entry.path())
            .collect();
        children.sort();
        queue.extend(children.into_iter().map(|child| (child, level + 1)));
    }
    found
}

pub(super) fn logger<R: Runtime>(window: WebviewWindow<R>) -> impl Fn(String) + Send + 'static {
    move |line: String| {
        let _ = window.emit("git-log", line);
    }
}

macro_rules! with_git {
    ($window:expr, $git:expr, $cwd:expr, |$g:ident| $body:expr) => {{
        let log = $crate::platform::git::logger($window);
        blocking(move || {
            let cwd = std::path::PathBuf::from(&$cwd);
            let $g = $crate::platform::git::Git {
                git: &$git,
                cwd: &cwd,
                log: &log,
            };
            $body
        })
        .await
    }};
}
pub(super) use with_git;

#[tauri::command]
pub async fn git_find(candidates: Vec<String>) -> Result<Option<GitFound>> {
    blocking(move || Ok(find(&candidates))).await
}

/// The repository containing `path`, if any.
#[tauri::command]
pub async fn git_root<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    path: String,
) -> Result<Option<String>> {
    with_git!(window, git, path, |g| root_for(&g, Path::new(&path)))
}

/// The repositories in a folder's subfolders (see `scan`).
#[tauri::command]
pub async fn git_scan<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    folder: String,
    depth: i64,
    ignored: Vec<String>,
) -> Result<Vec<String>> {
    let log = logger(window);
    blocking(move || Ok(scan(&git, Path::new(&folder), depth, &ignored, &log))).await
}

#[tauri::command]
pub async fn git_init<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    path: String,
) -> Result<()> {
    with_git!(window, git, path, |g| g.run(&["init"]).map(|_| ()))
}

#[tauri::command]
pub async fn git_status<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
) -> Result<Status> {
    with_git!(window, git, root, |g| {
        let out = g.run_with(
            &[
                "status",
                "-z",
                "--porcelain=v2",
                "--branch",
                "-uall",
                "--ignored=matching",
            ],
            None,
            // Status should not take the index lock from the user's own git.
            &[("GIT_OPTIONAL_LOCKS", "0")],
        )?;
        Ok(parse_status(&out.stdout))
    })
}

/// A file's content at `rev` ("HEAD", or "" for the index), as bytes.
#[tauri::command]
pub async fn git_show<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    rev: String,
    path: String,
) -> Result<Response> {
    with_git!(window, git, root, |g| {
        let object = format!("{rev}:{path}");
        g.run(&["cat-file", "blob", &object])
            .map(|out| Response::new(out.stdout))
            .map_err(|e| Error::new("ENOENT", e.message))
    })
}

#[tauri::command]
pub async fn git_stage<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    paths: Vec<String>,
) -> Result<()> {
    with_git!(window, git, root, |g| g.with_paths(&["add", "-A"], &paths))
}

#[tauri::command]
pub async fn git_unstage<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    paths: Vec<String>,
) -> Result<()> {
    with_git!(window, git, root, |g| {
        if g.has_head() {
            g.with_paths(&["reset", "-q", "HEAD"], &paths)
        } else {
            // Before the first commit there is no HEAD to reset to.
            g.with_paths(&["rm", "--cached", "-r", "-q"], &paths)
        }
    })
}

/// Puts tracked files back as the index has them.
#[tauri::command]
pub async fn git_discard<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    paths: Vec<String>,
) -> Result<()> {
    with_git!(window, git, root, |g| g
        .with_paths(&["checkout", "-q"], &paths))
}

#[tauri::command]
pub async fn git_commit<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    message: String,
    amend: bool,
    all: bool,
) -> Result<()> {
    with_git!(window, git, root, |g| {
        let mut args = vec!["commit", "--quiet"];
        if amend && message.trim().is_empty() {
            args.push("--no-edit");
        } else {
            args.extend(["--allow-empty-message", "--file", "-"]);
        }
        if amend {
            args.push("--amend");
        }
        if all {
            args.push("--all");
        }
        g.run_with(&args, Some(message.as_bytes()), &[]).map(|_| ())
    })
}

/// Undoes the last commit, keeping its changes staged. Returns its message.
#[tauri::command]
pub async fn git_undo_commit<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
) -> Result<String> {
    with_git!(window, git, root, |g| {
        let message = g.text(&["log", "--format=%B", "-n", "1", "HEAD"])?;
        if g.run(&["rev-parse", "--verify", "-q", "HEAD~"]).is_ok() {
            g.run(&["reset", "--soft", "HEAD~"])?;
        } else {
            // The first commit: back to no commits, everything staged.
            g.run(&["update-ref", "-d", "HEAD"])?;
        }
        Ok(message.trim_end().to_owned())
    })
}

#[tauri::command]
pub async fn git_refs<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
) -> Result<Vec<GitRef>> {
    with_git!(window, git, root, |g| {
        let out = g.text(&[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%00%(objectname:short)%00%(HEAD)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ])?;
        Ok(parse_refs(&out))
    })
}

/// The newest commits that changed a file, also under the names it had before.
#[tauri::command]
pub async fn git_file_history<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    path: String,
    limit: u32,
) -> Result<Vec<FileCommit>> {
    with_git!(window, git, root, |g| {
        // Nothing is committed yet.
        if g.run(&["rev-parse", "--verify", "--quiet", "HEAD"])
            .is_err()
        {
            return Ok(Vec::new());
        }
        let out = g.run(&[
            "--literal-pathspecs",
            "log",
            "--follow",
            HISTORY_FORMAT,
            "--name-status",
            "-z",
            "-n",
            &limit.to_string(),
            "--",
            &path,
        ])?;
        Ok(parse_history(&String::from_utf8_lossy(&out.stdout), &path))
    })
}

/// Switches to a branch, a remote branch (making a local one that tracks it)
/// or, detached, to any commit.
#[tauri::command]
pub async fn git_checkout<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    target: String,
    detach: bool,
    track: bool,
) -> Result<()> {
    with_git!(window, git, root, |g| {
        let mut args = vec!["checkout", "-q"];
        if detach {
            args.push("--detach");
        }
        if track {
            args.push("--track");
        }
        args.push(&target);
        args.push("--");
        g.run(&args).map(|_| ())
    })
}

#[tauri::command]
pub async fn git_create_branch<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    name: String,
    from: Option<String>,
) -> Result<()> {
    with_git!(window, git, root, |g| {
        let mut args = vec!["checkout", "-q", "-b", name.as_str()];
        if let Some(from) = from.as_deref() {
            args.push(from);
        }
        g.run(&args).map(|_| ())
    })
}

#[cfg(test)]
pub(super) mod testing {
    use super::*;

    /// A repository with config that ignores the user's own (signing, hooks).
    pub fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let git = find(&[]).expect("git is installed").path;
        let log = |_: String| {};
        let g = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        g.run(&["init", "-q", "-b", "main"]).unwrap();
        for (key, value) in [
            ("user.name", "Test"),
            ("user.email", "test@example.com"),
            ("commit.gpgsign", "false"),
            ("core.hooksPath", "/dev/null"),
            ("core.autocrlf", "false"),
        ] {
            g.run(&["config", key, value]).unwrap();
        }
        (dir, git)
    }

    pub fn commit_all(git: &Git, message: &str) {
        git.run(&["add", "-A"]).unwrap();
        git.run(&["commit", "-q", "-m", message]).unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{commit_all, repo};
    use super::*;

    fn no_log() -> impl Fn(String) {
        |_| {}
    }

    #[test]
    fn parses_porcelain_v2() {
        let output = b"# branch.oid 1234abcd\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
1 .M N... 100644 100644 100644 aaa aaa src/a.ts\0\
1 A. N... 000000 100644 100644 000 bbb new file.txt\0\
2 R. N... 100644 100644 100644 ccc ccc R100 renamed.md\0old name.md\0\
u UU N... 100644 100644 100644 100644 d1 d2 d3 conflict.txt\0\
? untracked/x.rs\0? .claude/worktrees/agent-1/\0! node_modules/\0";
        let status = parse_status(output);
        assert_eq!(
            status.head,
            Head {
                branch: Some("main".into()),
                commit: Some("1234abcd".into()),
                upstream: Some("origin/main".into()),
                ahead: 2,
                behind: 1,
            }
        );
        let files: Vec<(&str, &str, Option<&str>)> = status
            .files
            .iter()
            .map(|f| (f.xy.as_str(), f.path.as_str(), f.orig_path.as_deref()))
            .collect();
        assert_eq!(
            files,
            [
                (".M", "src/a.ts", None),
                ("A.", "new file.txt", None),
                ("R.", "renamed.md", Some("old name.md")),
                ("UU", "conflict.txt", None),
                ("??", "untracked/x.rs", None),
            ]
        );
        let hashes: Vec<Option<&str>> = status
            .files
            .iter()
            .map(|f| f.index_hash.as_deref())
            .collect();
        assert_eq!(hashes, [Some("aaa"), Some("bbb"), Some("ccc"), None, None]);
        assert_eq!(status.ignored, ["node_modules/"]);

        let fresh = parse_status(b"# branch.oid (initial)\0# branch.head (detached)\0");
        assert_eq!(fresh.head.commit, None);
        assert_eq!(fresh.head.branch, None);
    }

    #[test]
    fn parses_refs() {
        let refs = parse_refs("refs/heads/main\0abc1234\0*\nrefs/remotes/origin/HEAD\0abc1234\0 \nrefs/remotes/origin/dev\0def5678\0 \nrefs/tags/v1\0aaa\0 \n");
        let names: Vec<(&str, RefKind, bool)> = refs
            .iter()
            .map(|r| (r.name.as_str(), r.kind, r.current))
            .collect();
        assert_eq!(
            names,
            [
                ("main", RefKind::Head, true),
                ("origin/dev", RefKind::Remote, false),
                ("v1", RefKind::Tag, false),
            ]
        );
    }

    // WB-9
    #[test]
    fn stages_commits_and_switches_branches() {
        let (dir, git) = repo();
        let log = no_log();
        let g = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        let status = |g: &Git| {
            parse_status(
                &g.run(&["status", "-z", "--porcelain=v2", "--branch", "-uall"])
                    .unwrap()
                    .stdout,
            )
        };
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("sub/b.txt"), "two\n").unwrap();
        let s = status(&g);
        assert_eq!(s.files.iter().filter(|f| f.xy == "??").count(), 2);
        assert_eq!(s.head.branch.as_deref(), Some("main"));
        assert_eq!(s.head.commit, None);

        // Before the first commit, unstaging uses `git rm --cached`.
        g.with_paths(&["add", "-A"], &["a.txt".into()]).unwrap();
        assert!(status(&g)
            .files
            .iter()
            .any(|f| f.path == "a.txt" && f.xy == "A."));
        assert!(!g.has_head());
        g.with_paths(&["rm", "--cached", "-r", "-q"], &["a.txt".into()])
            .unwrap();
        assert!(status(&g)
            .files
            .iter()
            .any(|f| f.path == "a.txt" && f.xy == "??"));

        g.with_paths(&["add", "-A"], &["a.txt".into(), "sub/b.txt".into()])
            .unwrap();
        g.run_with(
            &["commit", "--quiet", "--allow-empty-message", "--file", "-"],
            Some(b"first\n\nbody"),
            &[],
        )
        .unwrap();
        assert!(g.has_head());
        assert_eq!(
            g.text(&["log", "--format=%B", "-n", "1"]).unwrap().trim(),
            "first\n\nbody"
        );
        assert!(status(&g).files.is_empty());

        // Modify, stage, unstage, discard.
        std::fs::write(dir.path().join("a.txt"), "changed\n").unwrap();
        assert!(status(&g)
            .files
            .iter()
            .any(|f| f.path == "a.txt" && f.xy == ".M"));
        g.with_paths(&["add", "-A"], &["a.txt".into()]).unwrap();
        assert!(status(&g)
            .files
            .iter()
            .any(|f| f.path == "a.txt" && f.xy == "M."));
        let staged = g.run(&["cat-file", "blob", ":a.txt"]).unwrap().stdout;
        assert_eq!(staged, b"changed\n");
        let head = g.run(&["cat-file", "blob", "HEAD:a.txt"]).unwrap().stdout;
        assert_eq!(head, b"one\n");
        g.with_paths(&["reset", "-q", "HEAD"], &["a.txt".into()])
            .unwrap();
        assert!(status(&g)
            .files
            .iter()
            .any(|f| f.path == "a.txt" && f.xy == ".M"));
        g.with_paths(&["checkout", "-q"], &["a.txt".into()])
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("a.txt")).unwrap(),
            "one\n"
        );

        // Rename shows as R with the old path.
        g.run(&["mv", "sub/b.txt", "sub/c.txt"]).unwrap();
        let renamed = status(&g);
        assert!(renamed.files.iter().any(|f| f.xy == "R."
            && f.path == "sub/c.txt"
            && f.orig_path.as_deref() == Some("sub/b.txt")));
        g.run_with(
            &["commit", "--quiet", "--allow-empty-message", "--file", "-"],
            Some(b"move"),
            &[],
        )
        .unwrap();

        // Branches.
        g.run(&["checkout", "-q", "-b", "feature"]).unwrap();
        assert_eq!(status(&g).head.branch.as_deref(), Some("feature"));
        let refs = parse_refs(
            &g.text(&[
                "for-each-ref",
                "--format=%(refname)%00%(objectname:short)%00%(HEAD)",
                "refs/heads",
            ])
            .unwrap(),
        );
        assert!(refs.iter().any(|r| r.name == "feature" && r.current));
        assert!(refs.iter().any(|r| r.name == "main" && !r.current));
        g.run(&["checkout", "-q", "main", "--"]).unwrap();
        assert_eq!(status(&g).head.branch.as_deref(), Some("main"));
        g.run(&["checkout", "-q", "--detach", "HEAD~", "--"])
            .unwrap();
        assert_eq!(status(&g).head.branch, None);
    }

    #[test]
    fn finds_the_root_from_a_subfolder() {
        let (dir, git) = repo();
        std::fs::create_dir_all(dir.path().join("a/b")).unwrap();
        let log = no_log();
        let sub = dir.path().join("a/b");
        let g = Git {
            git: &git,
            cwd: &sub,
            log: &log,
        };
        // Named as the caller named it, even through a symlink (/tmp on macOS).
        assert_eq!(
            root_for(&g, &sub).unwrap(),
            Some(dir.path().to_string_lossy().into_owned())
        );
        let outside = tempfile::tempdir().unwrap();
        let g = Git {
            git: &git,
            cwd: outside.path(),
            log: &log,
        };
        assert_eq!(root_for(&g, outside.path()).unwrap(), None);
    }

    #[test]
    fn finds_repositories_in_subfolders() {
        let dir = tempfile::tempdir().unwrap();
        let git = find(&[]).expect("git is installed").path;
        let log = no_log();
        let top = dir.path();
        for sub in ["web", "api", "node_modules/pkg", "deep/down", "plain"] {
            std::fs::create_dir_all(top.join(sub)).unwrap();
            if sub != "plain" {
                let cwd = top.join(sub);
                let g = Git {
                    git: &git,
                    cwd: &cwd,
                    log: &log,
                };
                g.run(&["init", "-q"]).unwrap();
            }
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(top.join("web"), top.join("link")).unwrap();
        // A part at a time, so that "deep/down" is written with the system's separator.
        let named = |subs: &[&str]| -> Vec<String> {
            subs.iter()
                .map(|sub| {
                    sub.split('/')
                        .fold(top.to_path_buf(), |path, part| path.join(part))
                        .to_string_lossy()
                        .into_owned()
                })
                .collect()
        };
        let ignored = ["node_modules".to_owned()];
        // One level down by default; in order, and not through the link.
        assert_eq!(scan(&git, top, 1, &ignored, &log), named(&["api", "web"]));
        assert_eq!(
            scan(&git, top, -1, &ignored, &log),
            named(&["api", "web", "deep/down"])
        );
        assert_eq!(
            scan(&git, top, 2, &[], &log),
            named(&["api", "web", "deep/down", "node_modules/pkg"])
        );
        assert_eq!(scan(&git, top, 0, &ignored, &log), Vec::<String>::new());
    }

    #[test]
    fn reports_failures_with_git_s_message() {
        let (dir, git) = repo();
        let lines = std::sync::Mutex::new(Vec::new());
        let log = |line: String| lines.lock().unwrap().push(line);
        let g = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        let err = g
            .run(&["checkout", "-q", "no-such-branch", "--"])
            .err()
            .unwrap();
        assert_eq!(err.code, "EGIT");
        assert!(err.message.contains("no-such-branch"), "{}", err.message);
        let logged = lines.lock().unwrap().join("\n");
        assert!(
            logged.contains("> git checkout -q no-such-branch --"),
            "{logged}"
        );
    }

    #[test]
    fn follows_a_file_through_its_names() {
        let (dir, git) = repo();
        let log = no_log();
        let g = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        let write = |name: &str, text: &str| std::fs::write(dir.path().join(name), text).unwrap();
        write("old name.txt", "a\nb\nc\n");
        commit_all(&g, "First");
        std::fs::rename(dir.path().join("old name.txt"), dir.path().join("new.txt")).unwrap();
        write("other.txt", "x");
        commit_all(&g, "Rename\n\nWith a reason");
        write("other.txt", "y");
        commit_all(&g, "Another file");
        write("new.txt", "a\nb\nc\nd\n");
        commit_all(&g, "Change");
        std::fs::remove_file(dir.path().join("new.txt")).unwrap();
        commit_all(&g, "Gone");
        let history = |limit: &str| {
            let out = g.run(&[
                "log",
                "--follow",
                HISTORY_FORMAT,
                "--name-status",
                "-z",
                "-n",
                limit,
                "--",
                "new.txt",
            ]);
            parse_history(&String::from_utf8_lossy(&out.unwrap().stdout), "new.txt")
        };
        let all = history("9");
        let seen: Vec<_> = all
            .iter()
            .map(|c| {
                (
                    c.message.as_str(),
                    c.path.as_str(),
                    c.before.as_deref(),
                    c.deleted,
                )
            })
            .collect();
        assert_eq!(
            seen,
            [
                ("Gone", "new.txt", Some("new.txt"), true),
                ("Change", "new.txt", Some("new.txt"), false),
                (
                    "Rename\n\nWith a reason",
                    "new.txt",
                    Some("old name.txt"),
                    false
                ),
                ("First", "old name.txt", None, false),
            ]
        );
        assert_eq!(all[3].parent, None);
        assert_eq!(all[2].parent.as_deref(), Some(all[3].hash.as_str()));
        assert!(all[0].authored > 1_600_000_000_000 && all[0].author == "Test");
        assert_eq!(history("2").len(), 2);
        assert!(parse_history("", "x").is_empty());
    }
}
