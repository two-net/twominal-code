//! Worktrees of a repository, and bringing their branches back (SRS AP-7).

use std::path::Path;
use std::time::Duration;

use tauri::{Runtime, WebviewWindow};

use super::error::{Error, Result};
use super::fs::blocking;
use super::git::{with_git, Git};
use super::paths::canonical;

/// Makes a worktree at `path` on a new branch, from the last commit.
fn add(git: &Git, path: &str, branch: &str) -> Result<()> {
    git.run(&["check-ref-format", "--branch", branch])?;
    git.run(&["worktree", "add", "-q", "-b", branch, "--", path, "HEAD"])
        .map(|_| ())
}

/// Whether the repository has a worktree there.
fn is_worktree(git: &Git, path: &Path) -> bool {
    let (Ok(path), Ok(list)) = (
        canonical(path),
        git.text(&["worktree", "list", "--porcelain", "-z"]),
    ) else {
        return false;
    };
    list.split('\0')
        .filter_map(|line| line.strip_prefix("worktree "))
        .any(|one| canonical(Path::new(one)).is_ok_and(|one| one == path))
}

/// Deletes what Git has left of a worktree: on Windows it cannot delete what a
/// program has open, and an agent that was just ended lets go a moment later.
fn remove_rest(path: &Path) -> std::io::Result<()> {
    let mut wait = Duration::from_millis(50);
    loop {
        match std::fs::remove_dir_all(path) {
            Err(_) if cfg!(windows) && wait.as_secs() < 2 && path.exists() => {
                std::thread::sleep(wait);
                wait *= 2;
            }
            result => return result,
        }
    }
}

/// Removes a worktree with everything in it, and its branch.
fn remove(git: &Git, path: &str, branch: Option<&str>) -> Result<()> {
    let folder = Path::new(path);
    let was = is_worktree(git, folder);
    if let Err(err) = git.run(&["worktree", "remove", "--force", "--", path]) {
        // The user may have removed it on their own. And Git forgets one also
        // if it could not delete all of it.
        if folder.exists() && (!was || is_worktree(git, folder) || remove_rest(folder).is_err()) {
            return Err(err);
        }
        git.run(&["worktree", "prune"])?;
    }
    if let Some(branch) = branch {
        let name = format!("refs/heads/{branch}");
        if git.run(&["show-ref", "--verify", "--quiet", &name]).is_ok() {
            git.run(&["branch", "-q", "-D", "--", branch])?;
        }
    }
    Ok(())
}

/// Merges `branch` into what is checked out; with `squash`, its changes are
/// staged and not committed. Returns the files with conflicts, which are then
/// left for the user as Git leaves them.
fn merge(git: &Git, branch: &str, squash: bool) -> Result<Vec<String>> {
    let name = format!("refs/heads/{branch}");
    let kind = if squash { "--squash" } else { "--no-edit" };
    let Err(err) = git.run(&["merge", "-q", kind, &name]) else {
        return Ok(Vec::new());
    };
    let unmerged = git.text(&["diff", "--name-only", "--diff-filter=U", "-z"])?;
    let files: Vec<String> = unmerged
        .split('\0')
        .filter(|f| !f.is_empty())
        .map(str::to_owned)
        .collect();
    // Without any, Git refused to begin.
    if files.is_empty() {
        Err(Error::new("EGIT", err.message))
    } else {
        Ok(files)
    }
}

/// How many commits `branch` has that are not in what is checked out.
fn ahead(git: &Git, branch: &str) -> Result<u32> {
    let range = format!("HEAD..refs/heads/{branch}");
    let count = git.text(&["rev-list", "--count", &range, "--"])?;
    count
        .trim()
        .parse()
        .map_err(|_| Error::new("EGIT", format!("git said {count:?}")))
}

/// Back to before a merge with conflicts. Also for a squashed one, which
/// `git merge --abort` does not know.
fn abort(git: &Git) -> Result<()> {
    git.run(&["reset", "-q", "--merge"]).map(|_| ())
}

#[tauri::command]
pub async fn git_worktree_add<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    path: String,
    branch: String,
) -> Result<()> {
    with_git!(window, git, root, |g| add(&g, &path, &branch))
}

#[tauri::command]
pub async fn git_worktree_remove<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    path: String,
    branch: Option<String>,
) -> Result<()> {
    with_git!(window, git, root, |g| remove(&g, &path, branch.as_deref()))
}

#[tauri::command]
pub async fn git_merge<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    branch: String,
    squash: bool,
) -> Result<Vec<String>> {
    with_git!(window, git, root, |g| merge(&g, &branch, squash))
}

#[tauri::command]
pub async fn git_ahead<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    branch: String,
) -> Result<u32> {
    with_git!(window, git, root, |g| ahead(&g, &branch))
}

#[tauri::command]
pub async fn git_merge_abort<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
) -> Result<()> {
    with_git!(window, git, root, |g| abort(&g))
}

#[cfg(test)]
mod tests {
    use super::super::git::testing::{commit_all, repo};
    use super::*;

    #[test]
    fn only_worktrees_are_removed() {
        let (dir, git) = repo();
        let log = |_: String| {};
        let main = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        commit_all(&main, "first");
        let place = tempfile::tempdir().unwrap();
        std::fs::write(place.path().join("mine.txt"), "").unwrap();
        assert!(remove(&main, place.path().to_str().unwrap(), None).is_err());
        assert!(remove(&main, dir.path().to_str().unwrap(), None).is_err());
        assert!(place.path().join("mine.txt").exists() && dir.path().join("a.txt").exists());
    }

    /// An agent that was just ended may still have its files open.
    #[cfg(windows)]
    #[test]
    fn a_worktree_goes_when_its_files_are_free() {
        use std::os::windows::fs::OpenOptionsExt;
        let (dir, git) = repo();
        let log = |_: String| {};
        let main = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        commit_all(&main, "first");
        let place = tempfile::tempdir().unwrap();
        let path = place.path().join("tree");
        let tree = path.to_str().unwrap();
        add(&main, tree, "agent/one").unwrap();
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(path.join("a.txt"))
            .unwrap();
        let holder = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(1500));
            drop(held);
        });
        remove(&main, tree, Some("agent/one")).unwrap();
        holder.join().unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn makes_merges_and_removes_worktrees() {
        let (dir, git) = repo();
        let log = |_: String| {};
        let main = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        let read = |name: &str| std::fs::read_to_string(dir.path().join(name)).unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        std::fs::write(dir.path().join("mine.txt"), "one\n").unwrap();
        commit_all(&main, "first");
        // The user's own change is neither taken along nor lost.
        std::fs::write(dir.path().join("mine.txt"), "in progress\n").unwrap();

        let place = tempfile::tempdir().unwrap();
        let path = place.path().join("new/tree");
        let tree = path.to_str().unwrap();
        assert!(add(&main, tree, "--force").is_err());
        assert!(add(&main, tree, "no..name").is_err());
        add(&main, tree, "agent/one").unwrap();
        assert!(add(
            &main,
            place.path().join("other").to_str().unwrap(),
            "agent/one"
        )
        .is_err());
        let work = Git {
            git: &git,
            cwd: &path,
            log: &log,
        };
        assert_eq!(
            std::fs::read_to_string(path.join("mine.txt")).unwrap(),
            "one\n"
        );

        assert_eq!(ahead(&main, "agent/one").unwrap(), 0);
        std::fs::write(path.join("a.txt"), "two\n").unwrap();
        commit_all(&work, "second");
        assert_eq!(ahead(&main, "agent/one").unwrap(), 1);
        assert!(ahead(&main, "no-such").is_err());
        assert_eq!(
            merge(&main, "agent/one", true).unwrap(),
            Vec::<String>::new()
        );
        assert_eq!(read("a.txt"), "two\n");
        assert_eq!(
            main.text(&["rev-list", "--count", "HEAD"]).unwrap().trim(),
            "1"
        );
        commit_all(&main, "squashed");

        // Both change the same line.
        std::fs::write(dir.path().join("a.txt"), "ours\n").unwrap();
        commit_all(&main, "ours");
        std::fs::write(dir.path().join("mine.txt"), "in progress again\n").unwrap();
        std::fs::write(path.join("a.txt"), "theirs\n").unwrap();
        commit_all(&work, "theirs");
        for squash in [false, true] {
            assert_eq!(merge(&main, "agent/one", squash).unwrap(), ["a.txt"]);
            assert!(read("a.txt").contains("<<<<<<<"));
            abort(&main).unwrap();
            assert_eq!(read("a.txt"), "ours\n");
            assert_eq!(read("mine.txt"), "in progress again\n");
        }

        // Git refuses to write over what is not committed.
        std::fs::write(dir.path().join("a.txt"), "not committed\n").unwrap();
        assert_eq!(merge(&main, "agent/one", false).unwrap_err().code, "EGIT");
        assert_eq!(read("a.txt"), "not committed\n");

        std::fs::write(path.join("new.txt"), "lost\n").unwrap();
        remove(&main, tree, Some("agent/one")).unwrap();
        assert!(!path.exists());
        assert!(main
            .run(&["rev-parse", "--verify", "-q", "refs/heads/agent/one"])
            .is_err());
        // Again, or after the user did it by hand.
        remove(&main, tree, Some("agent/one")).unwrap();
    }
}
