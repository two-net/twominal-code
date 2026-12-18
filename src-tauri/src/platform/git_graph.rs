//! The history of a repository for the Graph view (SRS WB-9): commits with
//! their parents and the branches and tags at them, and what each changed.

use serde::Serialize;
use tauri::{Runtime, WebviewWindow};

use super::error::{Error, Result};
use super::fs::blocking;
use super::git::{with_git, Git};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphCommit {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    /// Milliseconds since 1970.
    pub authored: i64,
    /// Full names: "refs/heads/main", "refs/remotes/origin/main", "refs/tags/v1".
    pub refs: Vec<String>,
    pub message: String,
}

/// What `git log` prints for each commit, as `parse_graph` reads it.
const GRAPH_FORMAT: &str = "--format=%H%x00%P%x00%aN%x00%aE%x00%at%x00%D%x00%B%x01";

fn parse_refs(decorations: &str) -> Vec<String> {
    decorations
        .split(", ")
        .filter_map(|one| {
            let name = one
                .strip_prefix("HEAD -> ")
                .or_else(|| one.strip_prefix("tag: "))
                .unwrap_or(one);
            // HEAD itself, and a remote's HEAD, only point at other refs.
            (name.starts_with("refs/")
                && !(name.starts_with("refs/remotes/") && name.ends_with("/HEAD")))
            .then(|| name.to_owned())
        })
        .collect()
}

fn parse_graph(text: &str) -> Vec<GraphCommit> {
    text.split('\u{1}')
        .filter_map(|record| {
            let mut fields = record.trim_start_matches('\n').splitn(7, '\0');
            let hash = fields.next().filter(|hash| !hash.is_empty())?.to_owned();
            let parents = fields
                .next()?
                .split(' ')
                .filter(|p| !p.is_empty())
                .map(str::to_owned)
                .collect();
            let author = fields.next()?.to_owned();
            let email = fields.next()?.to_owned();
            let authored = fields.next()?.parse::<i64>().ok()? * 1000;
            let refs = parse_refs(fields.next()?);
            let message = fields.next()?.trim_end().to_owned();
            Some(GraphCommit {
                hash,
                parents,
                author,
                email,
                authored,
                refs,
                message,
            })
        })
        .collect()
}

/// Revisions as the frontend names them; never an option.
fn check_revisions(revisions: &[String]) -> Result<()> {
    match revisions
        .iter()
        .find(|r| r.is_empty() || r.starts_with('-'))
    {
        Some(bad) => Err(Error::invalid(format!("'{bad}' names no commit"))),
        None => Ok(()),
    }
}

fn graph(
    git: &Git,
    revisions: &[String],
    all: bool,
    limit: u32,
    skip: u32,
) -> Result<Vec<GraphCommit>> {
    check_revisions(revisions)?;
    let (limit, skip) = (limit.to_string(), skip.to_string());
    let mut args = vec![
        "-c",
        "i18n.logOutputEncoding=UTF-8",
        "log",
        "--topo-order",
        "--decorate=full",
        GRAPH_FORMAT,
        "-n",
        &limit,
        "--skip",
        &skip,
    ];
    if all {
        args.push("--all");
    }
    // Those that are not there (yet) are left out, as a branch before its first commit.
    let known: Vec<&str> = revisions
        .iter()
        .map(String::as_str)
        .filter(|rev| {
            git.run(&["rev-parse", "--verify", "-q", &format!("{rev}^{{commit}}")])
                .is_ok()
        })
        .collect();
    if known.is_empty() && !all {
        return Ok(Vec::new());
    }
    args.extend(known);
    args.push("--");
    Ok(parse_graph(&String::from_utf8_lossy(
        &git.run(&args)?.stdout,
    )))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitChange {
    /// Git's letter: A, M, D, R, C or T.
    pub status: String,
    /// Relative to the root, with forward slashes.
    pub path: String,
    /// Where a rename or copy came from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orig_path: Option<String>,
}

/// Parses `git diff-tree -z --name-status`.
fn parse_changes(text: &str) -> Vec<CommitChange> {
    let mut fields = text.split('\0').filter(|f| !f.is_empty());
    let mut changes = Vec::new();
    while let Some(status) = fields.next() {
        let letter = status.get(..1).unwrap_or_default().to_owned();
        let Some(first) = fields.next() else { break };
        let (path, orig_path) = if letter == "R" || letter == "C" {
            match fields.next() {
                Some(second) => (second.to_owned(), Some(first.to_owned())),
                None => break,
            }
        } else {
            (first.to_owned(), None)
        };
        changes.push(CommitChange {
            status: letter,
            path,
            orig_path,
        });
    }
    changes
}

/// What a commit changed since its first parent, or since nothing.
fn changes(git: &Git, commit: &str) -> Result<Vec<CommitChange>> {
    check_revisions(&[commit.to_owned()])?;
    let parent = format!("{commit}^1");
    let has_parent = git.run(&["rev-parse", "--verify", "-q", &parent]).is_ok();
    let mut args = vec![
        "diff-tree",
        "-r",
        "-z",
        "--name-status",
        "-M",
        "--no-commit-id",
    ];
    if has_parent {
        args.push(&parent);
    } else {
        args.push("--root");
    }
    args.extend([commit, "--"]);
    Ok(parse_changes(&git.text(&args)?))
}

/// The newest commits of `revisions` (or of every branch and tag, with `all`), newest first.
#[tauri::command]
pub async fn git_graph<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    revisions: Vec<String>,
    all: bool,
    limit: u32,
    skip: u32,
) -> Result<Vec<GraphCommit>> {
    with_git!(window, git, root, |g| graph(
        &g, &revisions, all, limit, skip
    ))
}

/// Where two branches went apart, if they did.
#[tauri::command]
pub async fn git_merge_base<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    one: String,
    other: String,
) -> Result<Option<String>> {
    with_git!(window, git, root, |g| {
        check_revisions(&[one.clone(), other.clone()])?;
        Ok(g.text(&["merge-base", &one, &other])
            .ok()
            .map(|hash| hash.trim().to_owned())
            .filter(|hash| !hash.is_empty()))
    })
}

#[tauri::command]
pub async fn git_commit_changes<R: Runtime>(
    window: WebviewWindow<R>,
    git: String,
    root: String,
    commit: String,
) -> Result<Vec<CommitChange>> {
    with_git!(window, git, root, |g| changes(&g, &commit))
}

#[cfg(test)]
mod tests {
    use super::super::git::testing::{commit_all, repo};
    use super::*;

    #[test]
    fn parses_commits_with_their_refs() {
        let text = "a1\0b1 c1\0Ann\0ann@x\x001700000000\0HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v1\0Merge\n\nbody\n\x01\nb1\0\0Bo\0bo@x\x001600000000\0\0First\n\x01\n";
        let commits = parse_graph(text);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].parents, ["b1", "c1"]);
        assert_eq!(
            commits[0].refs,
            [
                "refs/heads/main",
                "refs/remotes/origin/main",
                "refs/tags/v1"
            ]
        );
        assert_eq!(commits[0].message, "Merge\n\nbody");
        assert_eq!(commits[0].authored, 1_700_000_000_000);
        assert_eq!(
            (
                commits[1].hash.as_str(),
                commits[1].parents.len(),
                commits[1].refs.len()
            ),
            ("b1", 0, 0)
        );
        assert_eq!(parse_refs("HEAD"), Vec::<String>::new());
    }

    #[test]
    fn parses_what_a_commit_changed() {
        let changes = parse_changes("M\0src/a.ts\0R087\0old name.md\0new name.md\0A\0b\0D\0c\0");
        let seen: Vec<_> = changes
            .iter()
            .map(|c| (c.status.as_str(), c.path.as_str(), c.orig_path.as_deref()))
            .collect();
        assert_eq!(
            seen,
            [
                ("M", "src/a.ts", None),
                ("R", "new name.md", Some("old name.md")),
                ("A", "b", None),
                ("D", "c", None)
            ]
        );
    }

    // WB-9
    #[test]
    fn reads_the_graph_of_branches() {
        let (dir, git) = repo();
        let log = |_: String| {};
        let g = Git {
            git: &git,
            cwd: dir.path(),
            log: &log,
        };
        let write = |name: &str, text: &str| std::fs::write(dir.path().join(name), text).unwrap();
        let head = |g: &Git| g.text(&["rev-parse", "HEAD"]).unwrap().trim().to_owned();
        let main = vec!["refs/heads/main".to_owned()];
        assert!(
            graph(&g, &main, false, 10, 0).unwrap().is_empty(),
            "before the first commit"
        );

        write("a.txt", "a\n");
        commit_all(&g, "First");
        let first = head(&g);
        g.run(&["checkout", "-q", "-b", "side"]).unwrap();
        write("old.txt", "one\ntwo\nthree\nfour\n");
        commit_all(&g, "Side");
        g.run(&["mv", "old.txt", "new.txt"]).unwrap();
        commit_all(&g, "Rename");
        let side = head(&g);
        g.run(&["checkout", "-q", "main"]).unwrap();
        write("a.txt", "b\n");
        commit_all(&g, "Main");
        g.run(&["merge", "-q", "--no-ff", "-m", "Merge side", "side"])
            .unwrap();
        g.run(&["tag", "v1"]).unwrap();
        let merge = head(&g);

        let commits = graph(&g, &main, false, 10, 0).unwrap();
        let subjects: Vec<&str> = commits.iter().map(|c| c.message.as_str()).collect();
        assert_eq!(subjects.len(), 5);
        assert_eq!(subjects[0], "Merge side");
        assert_eq!(subjects[4], "First");
        assert_eq!(commits[0].refs, ["refs/heads/main", "refs/tags/v1"]);
        assert_eq!(commits[0].parents.len(), 2);
        assert_eq!(
            commits.iter().find(|c| c.hash == side).unwrap().refs,
            ["refs/heads/side"]
        );
        assert_eq!(
            (commits[0].author.as_str(), commits[0].email.as_str()),
            ("Test", "test@example.com")
        );

        // A page further on.
        let page = graph(&g, &main, false, 2, 3).unwrap();
        assert_eq!(
            page.iter().map(|c| c.hash.as_str()).collect::<Vec<_>>(),
            commits[3..]
                .iter()
                .map(|c| c.hash.as_str())
                .collect::<Vec<_>>()
        );
        // A branch that is not there is left out; no option is taken.
        assert_eq!(
            graph(
                &g,
                &["refs/heads/side".into(), "refs/heads/nothing".into()],
                false,
                10,
                0
            )
            .unwrap()
            .len(),
            3
        );
        assert!(graph(&g, &["--output=/tmp/x".into()], false, 10, 0).is_err());
        assert_eq!(graph(&g, &[], true, 10, 0).unwrap().len(), 5);

        // What they changed.
        let renamed = changes(&g, &side).unwrap();
        assert_eq!(
            renamed,
            [CommitChange {
                status: "R".into(),
                path: "new.txt".into(),
                orig_path: Some("old.txt".into())
            }]
        );
        let added = changes(&g, &first).unwrap();
        assert_eq!(
            added,
            [CommitChange {
                status: "A".into(),
                path: "a.txt".into(),
                orig_path: None
            }]
        );
        // A merge, against its first parent.
        let merged: Vec<String> = changes(&g, &merge)
            .unwrap()
            .into_iter()
            .map(|c| c.path)
            .collect();
        assert_eq!(merged, ["new.txt"]);
    }
}
