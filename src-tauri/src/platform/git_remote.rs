//! Fetching, pulling and pushing (SRS WB-9), with the user's own
//! credential helpers and SSH agent. Nothing here can ask for a password: a
//! remote that needs one that no helper has fails with git's own message.

use serde::Serialize;
use tauri::{Runtime, WebviewWindow};

use super::error::{Error, Result};
use super::fs::blocking;
use super::git::{with_git, Git};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    pub name: String,
    pub fetch_url: Option<String>,
    pub push_url: Option<String>,
}

/// Parses `git remote -v`: "origin\t<url> (fetch)", then "(push)".
fn parse_remotes(text: &str) -> Vec<Remote> {
    let mut remotes: Vec<Remote> = Vec::new();
    for line in text.lines() {
        let Some((name, rest)) = line.split_once('\t') else {
            continue;
        };
        let (url, kind) = rest.rsplit_once(' ').unwrap_or((rest, ""));
        let index = match remotes.iter().position(|r| r.name == name) {
            Some(i) => i,
            None => {
                remotes.push(Remote {
                    name: name.to_owned(),
                    fetch_url: None,
                    push_url: None,
                });
                remotes.len() - 1
            }
        };
        let remote = &mut remotes[index];
        match kind {
            "(fetch)" => remote.fetch_url = Some(url.to_owned()),
            "(push)" => remote.push_url = Some(url.to_owned()),
            _ => {}
        }
    }
    remotes
}

/// The branch that is checked out, and where it pulls from: a remote and
/// the full name of the branch there ("refs/heads/main").
struct Upstream {
    branch: String,
    remote: String,
    merge: String,
}

fn config(git: &Git, key: &str) -> Option<String> {
    git.text(&["config", "--get", key])
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn current_branch(git: &Git) -> Option<String> {
    git.text(&["symbolic-ref", "--short", "-q", "HEAD"])
        .ok()
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
}

fn upstream(git: &Git) -> Result<Upstream> {
    let branch = current_branch(git).ok_or_else(|| {
        Error::new(
            "EGIT",
            "HEAD is not on a branch, so there is nothing to push or pull.",
        )
    })?;
    let remote = config(git, &format!("branch.{branch}.remote"));
    let merge = config(git, &format!("branch.{branch}.merge"));
    match (remote, merge) {
        (Some(remote), Some(merge)) => Ok(Upstream {
            branch,
            remote,
            merge,
        }),
        _ => Err(Error::new(
            "EGIT",
            format!("The branch '{branch}' has no upstream branch."),
        )),
    }
}

/// Whether the user has said how a pull joins branches that went apart.
fn pull_is_configured(git: &Git, branch: &str) -> bool {
    ["pull.rebase", "pull.ff", &format!("branch.{branch}.rebase")]
        .iter()
        .any(|key| config(git, key).is_some())
}

fn pull(git: &Git, rebase: bool) -> Result<()> {
    let upstream = upstream(git)?;
    let mut args = vec!["pull"];
    if rebase {
        args.push("--rebase");
    } else if !pull_is_configured(git, &upstream.branch) {
        // What git did before it asked to choose: merge.
        args.push("--no-rebase");
    }
    args.extend([upstream.remote.as_str(), upstream.merge.as_str()]);
    git.run(&args).map(|_| ())
}

/// Pushes the branch to its upstream, also under another name there.
fn push(git: &Git) -> Result<()> {
    let upstream = upstream(git)?;
    let refspec = format!("{}:{}", upstream.branch, upstream.merge);
    git.run(&["push", &upstream.remote, &refspec]).map(|_| ())
}

/// Pushes the branch to `remote` for the first time, and pulls from there after.
fn publish(git: &Git, remote: &str) -> Result<()> {
    let branch = current_branch(git).ok_or_else(|| {
        Error::new(
            "EGIT",
            "HEAD is not on a branch, so there is nothing to publish.",
        )
    })?;
    if remote.starts_with('-') {
        return Err(Error::invalid(format!("'{remote}' is no remote")));
    }
    git.run(&["push", "-u", remote, &branch]).map(|_| ())
}

/// As VS Code syncs: pull, then push what is still ahead.
fn sync(git: &Git, rebase: bool) -> Result<()> {
    pull(git, rebase)?;
    let ahead = git
        .text(&["rev-list", "--count", "@{upstream}..HEAD"])?
        .trim()
        .parse::<u32>()
        .unwrap_or(0);
    if ahead > 0 {
        push(git)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn git_remotes<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
) -> Result<Vec<Remote>> {
    with_git!(window, git, root, |g| Ok(parse_remotes(
        &g.text(&["remote", "-v"])?
    )))
}

/// Fetches from the branch's remote (or the first), or from all of them.
#[tauri::command]
pub async fn git_fetch<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    all: bool,
) -> Result<()> {
    with_git!(window, git, root, |g| {
        let args: &[&str] = if all { &["fetch", "--all"] } else { &["fetch"] };
        g.run(args).map(|_| ())
    })
}

#[tauri::command]
pub async fn git_pull<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    rebase: bool,
) -> Result<()> {
    with_git!(window, git, root, |g| pull(&g, rebase))
}

#[tauri::command]
pub async fn git_push<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
) -> Result<()> {
    with_git!(window, git, root, |g| push(&g))
}

#[tauri::command]
pub async fn git_publish<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    remote: String,
) -> Result<()> {
    with_git!(window, git, root, |g| publish(&g, &remote))
}

#[tauri::command]
pub async fn git_sync<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    rebase: bool,
) -> Result<()> {
    with_git!(window, git, root, |g| sync(&g, rebase))
}

#[cfg(test)]
mod tests {
    use super::super::git::parse_status;
    use super::super::git::testing::{commit_all, repo};
    use super::*;

    #[test]
    fn parses_remotes() {
        let text = "origin\tgit@github.com:a/b.git (fetch)\norigin\tgit@github.com:a/b.git (push)\nup stream\thttps://x/y (fetch)\nup stream\tno_push (push)\n";
        assert_eq!(
            parse_remotes(text),
            [
                Remote {
                    name: "origin".into(),
                    fetch_url: Some("git@github.com:a/b.git".into()),
                    push_url: Some("git@github.com:a/b.git".into()),
                },
                Remote {
                    name: "up stream".into(),
                    fetch_url: Some("https://x/y".into()),
                    push_url: Some("no_push".into()),
                },
            ]
        );
        assert!(parse_remotes("").is_empty());
    }

    /// Two clones of one remote, as two people have them.
    // WB-9
    #[test]
    fn publishes_pushes_pulls_and_syncs() {
        let (one_dir, git) = repo();
        let (two_dir, _) = repo();
        let remote_dir = tempfile::tempdir().unwrap();
        let log = |_: String| {};
        fn at<'a>(git: &'a str, dir: &'a std::path::Path, log: &'a dyn Fn(String)) -> Git<'a> {
            Git { git, cwd: dir, log }
        }
        let (one, two, remote) = (
            at(&git, one_dir.path(), &log),
            at(&git, two_dir.path(), &log),
            at(&git, remote_dir.path(), &log),
        );
        remote.run(&["init", "-q", "--bare", "-b", "main"]).unwrap();
        let url = remote_dir.path().to_string_lossy().into_owned();
        let head = |g: &Git| {
            parse_status(
                &g.run(&["status", "-z", "--porcelain=v2", "--branch"])
                    .unwrap()
                    .stdout,
            )
            .head
        };
        let write = |dir: &std::path::Path, name: &str, text: &str| {
            std::fs::write(dir.join(name), text).unwrap()
        };

        // Nothing to push to yet.
        write(one_dir.path(), "a.txt", "1\n");
        commit_all(&one, "First");
        let err = push(&one).err().unwrap();
        assert!(err.message.contains("no upstream"), "{}", err.message);
        one.run(&["remote", "add", "origin", &url]).unwrap();
        assert_eq!(
            parse_remotes(&one.text(&["remote", "-v"]).unwrap())[0].name,
            "origin"
        );
        publish(&one, "origin").unwrap();
        assert_eq!(head(&one).upstream.as_deref(), Some("origin/main"));
        assert!(publish(&one, "--force").is_err());

        // The other one gets it.
        two.run(&["remote", "add", "origin", &url]).unwrap();
        two.run(&["fetch", "-q", "origin"]).unwrap();
        two.run(&["checkout", "-q", "-B", "main", "--track", "origin/main"])
            .unwrap();
        assert_eq!(head(&two).commit, head(&one).commit);

        // Ahead, pushed by a sync.
        write(one_dir.path(), "a.txt", "2\n");
        commit_all(&one, "Second");
        assert_eq!(head(&one).ahead, 1);
        sync(&one, false).unwrap();
        assert_eq!((head(&one).ahead, head(&one).behind), (0, 0));

        // Behind, after a fetch; pulled.
        two.run(&["fetch", "-q"]).unwrap();
        assert_eq!(head(&two).behind, 1);
        pull(&two, false).unwrap();
        assert_eq!(head(&two).commit, head(&one).commit);

        // Both went on: a sync merges, as git did before it asked, and pushes.
        // (Unless this machine's own config says otherwise.)
        write(one_dir.path(), "one.txt", "x\n");
        commit_all(&one, "One");
        push(&one).unwrap();
        write(two_dir.path(), "two.txt", "y\n");
        commit_all(&two, "Two");
        two.run(&["fetch", "-q"]).unwrap();
        assert_eq!((head(&two).ahead, head(&two).behind), (1, 1));
        let configured = pull_is_configured(&two, "main");
        sync(&two, configured).unwrap();
        assert_eq!((head(&two).ahead, head(&two).behind), (0, 0));
        if !configured {
            let parents = two.text(&["log", "-1", "--format=%P"]).unwrap();
            assert_eq!(parents.split_whitespace().count(), 2, "a merge");
        }

        // Rebasing keeps the history straight.
        one.run(&["fetch", "-q"]).unwrap();
        pull(&one, false).unwrap();
        write(one_dir.path(), "one.txt", "z\n");
        commit_all(&one, "One more");
        write(two_dir.path(), "two.txt", "w\n");
        commit_all(&two, "Two more");
        push(&two).unwrap();
        sync(&one, true).unwrap();
        let parents = one.text(&["log", "-1", "--format=%P"]).unwrap();
        assert_eq!(parents.split_whitespace().count(), 1, "no merge");
        assert_eq!((head(&one).ahead, head(&one).behind), (0, 0));

        // A branch pushes to its upstream also under another name there.
        one.run(&["checkout", "-q", "-b", "local-name"]).unwrap();
        one.run(&["push", "-q", "origin", "local-name:other-name"])
            .unwrap();
        one.run(&["branch", "-q", "-u", "origin/other-name"])
            .unwrap();
        write(one_dir.path(), "b.txt", "b\n");
        commit_all(&one, "On the other");
        push(&one).unwrap();
        assert_eq!(
            remote.text(&["rev-parse", "other-name"]).unwrap(),
            one.text(&["rev-parse", "HEAD"]).unwrap()
        );
    }
}
