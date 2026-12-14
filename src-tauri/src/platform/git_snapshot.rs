//! Snapshots of a working copy, for finding what a command changed in it
//! (SRS AP-4). A snapshot is a Git tree made with an index and an object
//! folder of its own in the app's cache, so nothing is ever written to the
//! repository. Ignored files are not in it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

use super::error::{Error, Result};
use super::fs::blocking;
use super::git::{with_git, Git};
use super::session::safe_id;

/// Untracked files above this are noticed, but not kept: there may be gigabytes.
const KEPT_SIZE_LIMIT: u64 = 1024 * 1024;

/// What the user's own config must not do to a snapshot: run hooks, write
/// beside the index, or (Git LFS) store objects in the repository.
const CONFIG: [&str; 14] = [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.splitIndex=false",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.safecrlf=false",
    "-c",
    "filter.lfs.process=",
    "-c",
    "filter.lfs.clean=",
    "-c",
    "filter.lfs.required=false",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Snapshot {
    tree: String,
    /// Large untracked files, with their size and time.
    large: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    Added,
    Changed,
    Deleted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotChange {
    /// Relative to the repository root, with forward slashes.
    pub path: String,
    pub kind: ChangeKind,
    /// Whether both sides can be read back: not for links and large files.
    pub kept: bool,
}

/// One caller's snapshots: they share an index, which makes every one after
/// the first as quick as `git status`.
struct Store<'a> {
    git: &'a Git<'a>,
    env: Vec<(&'static str, String)>,
    index: PathBuf,
}

impl<'a> Store<'a> {
    fn open(git: &'a Git<'a>, dir: &Path) -> Result<Self> {
        let objects = dir.join("objects");
        std::fs::create_dir_all(&objects)?;
        let index = dir.join("index");
        let repository = git_path(git, "objects")?;
        let env = vec![
            ("GIT_INDEX_FILE", index.to_string_lossy().into_owned()),
            (
                "GIT_OBJECT_DIRECTORY",
                objects.to_string_lossy().into_owned(),
            ),
            ("GIT_ALTERNATE_OBJECT_DIRECTORIES", quoted(&repository)),
            ("GIT_OPTIONAL_LOCKS", "0".to_owned()),
        ];
        Ok(Self { git, env, index })
    }

    fn run(&self, args: &[&str], stdin: Option<&[u8]>) -> Result<Vec<u8>> {
        let mut all = CONFIG.to_vec();
        all.extend(args);
        let env: Vec<(&str, &str)> = self.env.iter().map(|(k, v)| (*k, v.as_str())).collect();
        Ok(self.git.run_with(&all, stdin, &env)?.stdout)
    }

    fn take(&self) -> Result<Snapshot> {
        if !self.index.exists() {
            // What the user's index knows of unchanged files need not be read again.
            let own = git_path(self.git, "index")?;
            if own.exists() {
                std::fs::copy(own, &self.index)?;
            }
        }
        self.run(&["add", "-u"], None)?;
        let others = self.run(&["ls-files", "--others", "--exclude-standard", "-z"], None)?;
        let mut small = Vec::new();
        let mut large = BTreeMap::new();
        for name in others.split(|b| *b == 0) {
            // A folder is another repository.
            if name.is_empty() || name.ends_with(b"/") {
                continue;
            }
            let path = String::from_utf8_lossy(name).into_owned();
            let Ok(info) = std::fs::symlink_metadata(self.git.cwd.join(&path)) else {
                continue;
            };
            if info.len() > KEPT_SIZE_LIMIT {
                let time = info
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_nanos());
                large.insert(path, format!("{}-{time}", info.len()));
            } else {
                small.extend_from_slice(name);
                small.push(0);
            }
        }
        if !small.is_empty() {
            // A file gone since is no error with --remove.
            self.run(
                &["update-index", "--add", "--remove", "-z", "--stdin"],
                Some(&small),
            )?;
        }
        let tree = String::from_utf8_lossy(&self.run(&["write-tree"], None)?)
            .trim()
            .to_owned();
        Ok(Snapshot { tree, large })
    }

    fn changes(&self, from: &Snapshot, to: &Snapshot) -> Result<Vec<SnapshotChange>> {
        let output = if from.tree == to.tree {
            Vec::new()
        } else {
            let (a, b) = (object_id(&from.tree)?, object_id(&to.tree)?);
            self.run(
                &["diff-tree", "-r", "-z", "--raw", "--no-renames", a, b],
                None,
            )?
        };
        let mut changes = parse_raw(&output);
        for (path, stamp) in &to.large {
            let kind = match from.large.get(path) {
                Some(before) if before == stamp => continue,
                Some(_) => ChangeKind::Changed,
                None => ChangeKind::Added,
            };
            // A small file that grew is in the trees already.
            if !changes.iter().any(|c| &c.path == path) {
                changes.push(SnapshotChange {
                    path: path.clone(),
                    kind,
                    kept: false,
                });
            }
        }
        for path in from.large.keys().filter(|p| !to.large.contains_key(*p)) {
            match changes.iter_mut().find(|c| &c.path == path) {
                // It shrank: its earlier content was never kept.
                Some(change) => {
                    change.kind = ChangeKind::Changed;
                    change.kept = false;
                }
                None => changes.push(SnapshotChange {
                    path: path.clone(),
                    kind: ChangeKind::Deleted,
                    kept: false,
                }),
            }
        }
        Ok(changes)
    }

    /// A file as it was, with the line ends and filters of the working copy.
    fn show(&self, tree: &str, path: &str) -> Result<Vec<u8>> {
        let object = format!("{}:{path}", object_id(tree)?);
        let size = String::from_utf8_lossy(&self.run(&["cat-file", "-s", &object], None)?)
            .trim()
            .parse::<u64>()
            .unwrap_or(u64::MAX);
        if size > KEPT_SIZE_LIMIT {
            return Err(Error::new("EFBIG", format!("{path} is too large")));
        }
        let bytes = self.run(&["cat-file", "--filters", &object], None)?;
        // The pointer is not what the user has in the file.
        if bytes.starts_with(b"version https://git-lfs.github.com/spec/") {
            return Err(Error::new("ENOTSUP", format!("{path} is in Git LFS")));
        }
        Ok(bytes)
    }
}

/// Keeps what the webview gives as a tree from being read as an option.
fn object_id(id: &str) -> Result<&str> {
    if !id.is_empty() && id.chars().all(|c| c.is_ascii_hexdigit()) {
        Ok(id)
    } else {
        Err(Error::invalid("not a snapshot"))
    }
}

fn git_path(git: &Git, name: &str) -> Result<PathBuf> {
    let out = git.text(&["rev-parse", "--git-path", name])?;
    Ok(git.cwd.join(out.trim_end_matches(['\n', '\r'])))
}

/// One entry of a path list for Git, which takes the quotes of C for names
/// with a separator in them.
fn quoted(path: &Path) -> String {
    let path = path.to_string_lossy();
    let separator = if cfg!(windows) { ';' } else { ':' };
    if path.contains(separator) || path.starts_with('"') {
        format!("\"{}\"", path.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        path.into_owned()
    }
}

/// Parses `git diff-tree -r -z --raw`: ":mode mode id id status", then the path.
fn parse_raw(output: &[u8]) -> Vec<SnapshotChange> {
    let text = String::from_utf8_lossy(output);
    let mut records = text.split('\0');
    let mut changes = Vec::new();
    while let (Some(head), Some(path)) = (records.next(), records.next()) {
        let fields: Vec<&str> = head.trim_start_matches(':').split(' ').collect();
        let [from_mode, to_mode, from_id, to_id, status] = fields.as_slice() else {
            break;
        };
        let modes = [*from_mode, *to_mode];
        // Another repository, or only the permission to execute.
        if modes.contains(&"160000") || from_id == to_id {
            continue;
        }
        changes.push(SnapshotChange {
            path: path.to_owned(),
            kind: match *status {
                "A" => ChangeKind::Added,
                "D" => ChangeKind::Deleted,
                _ => ChangeKind::Changed,
            },
            kept: !modes.contains(&"120000"),
        });
    }
    changes
}

fn stores<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    Ok(app.path().app_cache_dir()?.join("git-snapshots"))
}

fn store_dir<R: Runtime>(app: &AppHandle<R>, store: &str) -> Result<PathBuf> {
    let id = safe_id(store).ok_or_else(|| Error::invalid("not a store"))?;
    Ok(stores(app)?.join(id))
}

/// Removes what a run of the app that ended badly left. Call before any window opens.
pub fn clear<R: Runtime>(app: &AppHandle<R>) {
    if let Ok(dir) = stores(app) {
        std::thread::spawn({
            // Moved away first, so that a new store is not taken with it.
            let old = dir.with_extension("old");
            let _ = super::fs::move_to(&dir, &old);
            move || std::fs::remove_dir_all(old)
        });
    }
}

#[tauri::command]
pub async fn git_snapshot<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    store: String,
) -> Result<Snapshot> {
    let dir = store_dir(window.app_handle(), &store)?;
    with_git!(window, git, root, |g| Store::open(&g, &dir)?.take())
}

#[tauri::command]
pub async fn git_snapshot_changes<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    store: String,
    from: Snapshot,
    to: Snapshot,
) -> Result<Vec<SnapshotChange>> {
    let dir = store_dir(window.app_handle(), &store)?;
    with_git!(window, git, root, |g| Store::open(&g, &dir)?
        .changes(&from, &to))
}

/// A file's content in a snapshot, as bytes.
#[tauri::command]
pub async fn git_snapshot_show<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    store: String,
    snapshot: Snapshot,
    path: String,
) -> Result<Response> {
    let dir = store_dir(window.app_handle(), &store)?;
    with_git!(window, git, root, |g| Store::open(&g, &dir)?
        .show(&snapshot.tree, &path)
        .map(Response::new))
}

#[tauri::command]
pub async fn git_snapshot_drop<R: Runtime>(app: AppHandle<R>, store: String) -> Result<()> {
    let dir = store_dir(&app, &store)?;
    blocking(move || match std::fs::remove_dir_all(dir) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err.into()),
        _ => Ok(()),
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::super::git::testing::{commit_all, repo};
    use super::*;

    /// Every file under `dir` with its content.
    fn files(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut found = BTreeMap::new();
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                found.extend(files(&path));
            } else {
                found.insert(path.clone(), std::fs::read(&path).unwrap());
            }
        }
        found
    }

    fn show(changes: &[SnapshotChange]) -> Vec<String> {
        changes
            .iter()
            .map(|c| format!("{:?} {}{}", c.kind, c.path, if c.kept { "" } else { " -" }))
            .collect()
    }

    #[test]
    fn finds_what_a_command_changed_and_leaves_the_repository_alone() {
        let (dir, git) = repo();
        let log = |_: String| {};
        let g = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        let at = |name: &str| dir.path().join(name);
        std::fs::write(at(".gitignore"), "ignored\n").unwrap();
        std::fs::write(at("same.txt"), "same\n").unwrap();
        std::fs::write(at("edited.txt"), "one\n").unwrap();
        std::fs::write(at("gone.txt"), "gone\n").unwrap();
        commit_all(&g, "first");
        // Work in progress: staged, not staged, and untracked.
        std::fs::write(at("edited.txt"), "two\n").unwrap();
        g.run(&["add", "edited.txt"]).unwrap();
        std::fs::write(at("edited.txt"), "three\n").unwrap();
        std::fs::write(at("my [notes].txt"), "mine\n").unwrap();
        std::fs::write(at("big"), vec![b'x'; KEPT_SIZE_LIMIT as usize + 1]).unwrap();

        let own = files(&at(".git"));
        let cache = tempfile::tempdir().unwrap();
        let store = Store::open(&g, cache.path()).unwrap();
        let before = store.take().unwrap();
        let unchanged = store.take().unwrap();
        assert_eq!(unchanged, before);
        assert!(store.changes(&before, &unchanged).unwrap().is_empty());

        std::fs::write(at("edited.txt"), "four\n").unwrap();
        std::fs::remove_file(at("gone.txt")).unwrap();
        std::fs::write(at("my [notes].txt"), "theirs\n").unwrap();
        std::fs::create_dir(at("sub")).unwrap();
        std::fs::write(at("sub/new.txt"), "new\n").unwrap();
        std::fs::write(at("ignored"), "not seen\n").unwrap();
        std::fs::write(at("big"), vec![b'y'; KEPT_SIZE_LIMIT as usize + 2]).unwrap();
        let after = store.take().unwrap();
        assert_eq!(
            show(&store.changes(&before, &after).unwrap()),
            [
                "Changed edited.txt",
                "Deleted gone.txt",
                "Changed my [notes].txt",
                "Added sub/new.txt",
                "Changed big -",
            ]
        );
        assert_eq!(store.show(&before.tree, "edited.txt").unwrap(), b"three\n");
        assert_eq!(store.show(&before.tree, "gone.txt").unwrap(), b"gone\n");
        assert_eq!(
            store.show(&before.tree, "my [notes].txt").unwrap(),
            b"mine\n"
        );
        assert_eq!(store.show(&after.tree, "sub/new.txt").unwrap(), b"new\n");
        assert!(store.show("--help", "edited.txt").is_err());

        std::fs::write(at("big"), "small now\n").unwrap();
        std::fs::remove_file(at("sub/new.txt")).unwrap();
        let last = store.take().unwrap();
        assert_eq!(
            show(&store.changes(&after, &last).unwrap()),
            ["Changed big -", "Deleted sub/new.txt"]
        );
        assert_eq!(files(&at(".git")), own);
    }

    #[test]
    fn works_before_the_first_commit_and_in_a_worktree() {
        let (dir, git) = repo();
        let log = |_: String| {};
        let g = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        let cache = tempfile::tempdir().unwrap();
        let store = Store::open(&g, cache.path()).unwrap();
        let before = store.take().unwrap();
        std::fs::write(dir.path().join("a.txt"), "two\n").unwrap();
        let after = store.take().unwrap();
        assert_eq!(
            show(&store.changes(&before, &after).unwrap()),
            ["Changed a.txt"]
        );
        commit_all(&g, "first");

        // The objects are then under a path with the separator of path lists in it.
        let place = tempfile::tempdir().unwrap();
        let clone = place.path().join(if cfg!(windows) { "a;b" } else { "a:b" });
        g.run(&[
            "clone",
            "-q",
            "-c",
            "core.autocrlf=false",
            ".",
            clone.to_str().unwrap(),
        ])
        .unwrap();
        let tree = place.path().join("tree");
        let g = Git {
            git: &git,
            cwd: &clone,
            log: &log,
        };
        g.run(&["worktree", "add", "-q", tree.to_str().unwrap()])
            .unwrap();
        let g = Git {
            git: &git,
            cwd: &tree,
            log: &log,
        };
        let cache = tempfile::tempdir().unwrap();
        let store = Store::open(&g, &cache.path().join("new")).unwrap();
        let before = store.take().unwrap();
        std::fs::remove_file(tree.join("a.txt")).unwrap();
        let after = store.take().unwrap();
        assert_eq!(
            show(&store.changes(&before, &after).unwrap()),
            ["Deleted a.txt"]
        );
        assert_eq!(store.show(&before.tree, "a.txt").unwrap(), b"two\n");
    }

    #[test]
    fn reads_files_back_as_they_are_in_the_working_copy() {
        let (dir, git) = repo();
        let log = |_: String| {};
        let g = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        let at = |name: &str| dir.path().join(name);
        // A filter that would fail if it ran, as Git LFS is one that writes to .git.
        g.run(&["config", "filter.lfs.clean", "false"]).unwrap();
        std::fs::write(at(".gitattributes"), "*.crlf text eol=crlf\n").unwrap();
        std::fs::write(at("a.crlf"), "one\r\ntwo\r\n").unwrap();
        commit_all(&g, "first");
        std::fs::write(
            at(".gitattributes"),
            "*.crlf text eol=crlf\n*.bin filter=lfs\n",
        )
        .unwrap();
        std::fs::write(at("a.bin"), "raw\n").unwrap();
        std::fs::write(
            at("b.bin"),
            "version https://git-lfs.github.com/spec/v1\noid sha256:0\n",
        )
        .unwrap();
        let cache = tempfile::tempdir().unwrap();
        let store = Store::open(&g, cache.path()).unwrap();
        let snapshot = store.take().unwrap();
        assert_eq!(
            store.show(&snapshot.tree, "a.crlf").unwrap(),
            b"one\r\ntwo\r\n"
        );
        assert_eq!(store.show(&snapshot.tree, "a.bin").unwrap(), b"raw\n");
        assert_eq!(
            store.show(&snapshot.tree, "b.bin").unwrap_err().code,
            "ENOTSUP"
        );
    }
}
