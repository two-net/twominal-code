//! Watches workspace folders and tells the window what changed.
//!
//! One recursive watch per folder, debounced. Each batch of events becomes a
//! list of changes, one per path (added, changed or deleted), checked against
//! the disk, and goes to the webview over a channel. Paths matching the
//! `files.watcherExclude` globs are dropped here, before they cross IPC.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use globset::{Glob, GlobSet, GlobSetBuilder};
use notify_debouncer_full::notify::event::{ModifyKind, RenameMode};
use notify_debouncer_full::notify::{Event, EventKind, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{new_debouncer, DebounceEventResult, Debouncer, RecommendedCache};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{Runtime, State, WebviewWindow};

use super::error::{Error, Result};

const DEBOUNCE: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Added,
    Changed,
    Deleted,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Change {
    pub kind: ChangeKind,
    pub path: String,
}

type Watcher = Debouncer<RecommendedWatcher, RecommendedCache>;

/// The running watches, by window and the window's own id for each.
#[derive(Default)]
pub struct Watchers {
    inner: Mutex<HashMap<(String, u32), Watcher>>,
}

impl Watchers {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<(String, u32), Watcher>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Stops every watch of a window that has closed.
    pub fn window_destroyed(&self, label: &str) {
        self.lock().retain(|(window, _), _| window != label);
    }
}

/// Starts watching `path` and everything under it. Changes arrive on
/// `channel` as batches; `id` names this watch for `watch_stop`.
#[tauri::command]
pub fn watch_start<R: Runtime>(
    window: WebviewWindow<R>,
    watchers: State<'_, Watchers>,
    id: u32,
    path: PathBuf,
    excludes: Vec<String>,
    channel: Channel<Vec<Change>>,
) -> Result<()> {
    let exclude = glob_set(&excludes);
    let root = path.clone();
    let mut debouncer =
        new_debouncer(
            DEBOUNCE,
            None,
            move |result: DebounceEventResult| match result {
                Ok(events) => {
                    let events: Vec<Event> = events.into_iter().map(|e| e.event).collect();
                    let changes = changes(&events, &root, &exclude, |p| p.exists());
                    if !changes.is_empty() {
                        if let Err(err) = channel.send(changes) {
                            log::warn!("cannot send file changes: {err}");
                        }
                    }
                }
                Err(errors) => {
                    for err in errors {
                        log::warn!("file watcher: {err}");
                    }
                }
            },
        )
        .map_err(|e| Error::new("EIO", e.to_string()))?;
    debouncer
        .watch(&path, RecursiveMode::Recursive)
        .map_err(|e| Error::new("EIO", format!("cannot watch {}: {e}", path.display())))?;
    watchers
        .lock()
        .insert((window.label().to_owned(), id), debouncer);
    Ok(())
}

#[tauri::command]
pub fn watch_stop<R: Runtime>(window: WebviewWindow<R>, watchers: State<'_, Watchers>, id: u32) {
    watchers.lock().remove(&(window.label().to_owned(), id));
}

/// VS Code's patterns are globs on paths relative to the folder, with `/`.
/// A pattern that is not a valid glob is ignored.
fn glob_set(patterns: &[String]) -> GlobSet {
    let mut builder = GlobSetBuilder::new();
    for pattern in patterns {
        match Glob::new(pattern) {
            Ok(glob) => {
                builder.add(glob);
            }
            Err(err) => log::warn!("ignoring watcher exclude {pattern:?}: {err}"),
        }
    }
    builder.build().unwrap_or_else(|_| GlobSet::empty())
}

fn excluded(path: &Path, root: &Path, exclude: &GlobSet) -> bool {
    match path.strip_prefix(root) {
        Ok(relative) => {
            let relative = relative.to_string_lossy().replace('\\', "/");
            exclude.is_match(relative.as_str())
        }
        Err(_) => exclude.is_match(path),
    }
}

/// Turns a batch of events into one change per path.
///
/// Events for the same path merge as in VS Code: added then deleted is
/// nothing, deleted then added is a change, added then changed stays added.
/// The result is then checked against the disk (`exists`), because the
/// events of a rename or an atomic save do not always say which side is
/// which.
pub fn changes(
    events: &[Event],
    root: &Path,
    exclude: &GlobSet,
    exists: impl Fn(&Path) -> bool,
) -> Vec<Change> {
    let mut order: Vec<PathBuf> = Vec::new();
    let mut merged: HashMap<PathBuf, Option<ChangeKind>> = HashMap::new();
    let mut record = |path: &Path, kind: ChangeKind| {
        if excluded(path, root, exclude) {
            return;
        }
        let entry = merged.entry(path.to_path_buf()).or_insert_with(|| {
            order.push(path.to_path_buf());
            None
        });
        *entry = match (*entry, kind) {
            (None, kind) => Some(kind),
            (Some(ChangeKind::Added), ChangeKind::Deleted) => None,
            (Some(ChangeKind::Added), _) => Some(ChangeKind::Added),
            (Some(ChangeKind::Deleted), ChangeKind::Added | ChangeKind::Changed) => {
                Some(ChangeKind::Changed)
            }
            (Some(_), kind) => Some(kind),
        };
    };

    for event in events {
        let by_existence = |path: &Path, present: ChangeKind| {
            if exists(path) {
                present
            } else {
                ChangeKind::Deleted
            }
        };
        match event.kind {
            EventKind::Access(_) => {}
            EventKind::Create(_) => event
                .paths
                .iter()
                .for_each(|p| record(p, ChangeKind::Added)),
            EventKind::Remove(_) => event
                .paths
                .iter()
                .for_each(|p| record(p, ChangeKind::Deleted)),
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)) if event.paths.len() == 2 => {
                record(&event.paths[0], ChangeKind::Deleted);
                record(&event.paths[1], ChangeKind::Added);
            }
            EventKind::Modify(ModifyKind::Name(RenameMode::From)) => event
                .paths
                .iter()
                .for_each(|p| record(p, ChangeKind::Deleted)),
            EventKind::Modify(ModifyKind::Name(RenameMode::To)) => event
                .paths
                .iter()
                .for_each(|p| record(p, ChangeKind::Added)),
            EventKind::Modify(ModifyKind::Name(_)) => event
                .paths
                .iter()
                .for_each(|p| record(p, by_existence(p, ChangeKind::Added))),
            _ => event
                .paths
                .iter()
                .for_each(|p| record(p, by_existence(p, ChangeKind::Changed))),
        }
    }

    order
        .into_iter()
        .filter_map(|path| {
            let kind = merged[&path]?;
            let kind = match (kind, exists(&path)) {
                (ChangeKind::Deleted, true) => ChangeKind::Changed,
                (ChangeKind::Added, false) => return None,
                (_, false) => ChangeKind::Deleted,
                (kind, true) => kind,
            };
            Some(Change {
                kind,
                path: path.to_string_lossy().into_owned(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify_debouncer_full::notify::event::{CreateKind, DataChange, RemoveKind};
    use std::collections::HashSet;

    fn event(kind: EventKind, paths: &[&str]) -> Event {
        let mut event = Event::new(kind);
        for path in paths {
            event = event.add_path(PathBuf::from(path));
        }
        event
    }

    fn run(events: &[Event], on_disk: &[&str]) -> Vec<(ChangeKind, String)> {
        run_excluding(events, on_disk, &[])
    }

    fn run_excluding(
        events: &[Event],
        on_disk: &[&str],
        excludes: &[&str],
    ) -> Vec<(ChangeKind, String)> {
        let on_disk: HashSet<PathBuf> = on_disk.iter().map(PathBuf::from).collect();
        let excludes: Vec<String> = excludes.iter().map(|s| s.to_string()).collect();
        changes(events, Path::new("/root"), &glob_set(&excludes), |p| {
            on_disk.contains(p)
        })
        .into_iter()
        .map(|c| (c.kind, c.path))
        .collect()
    }

    const CREATE: EventKind = EventKind::Create(CreateKind::File);
    const REMOVE: EventKind = EventKind::Remove(RemoveKind::File);
    const WRITE: EventKind = EventKind::Modify(ModifyKind::Data(DataChange::Content));

    #[test]
    fn a_new_file_written_to_is_added() {
        let events = [event(CREATE, &["/root/a"]), event(WRITE, &["/root/a"])];
        assert_eq!(
            run(&events, &["/root/a"]),
            vec![(ChangeKind::Added, "/root/a".into())]
        );
    }

    #[test]
    fn a_file_created_and_removed_is_nothing() {
        let events = [event(CREATE, &["/root/a"]), event(REMOVE, &["/root/a"])];
        assert_eq!(run(&events, &[]), vec![]);
    }

    #[test]
    fn an_atomic_save_is_a_change() {
        // Editors that save by writing a new file and renaming it over the
        // old one produce a delete and a create for the same path.
        let events = [event(REMOVE, &["/root/a"]), event(CREATE, &["/root/a"])];
        assert_eq!(
            run(&events, &["/root/a"]),
            vec![(ChangeKind::Changed, "/root/a".into())]
        );
    }

    #[test]
    fn a_rename_deletes_the_old_name_and_adds_the_new() {
        let rename = EventKind::Modify(ModifyKind::Name(RenameMode::Both));
        let events = [event(rename, &["/root/old", "/root/new"])];
        assert_eq!(
            run(&events, &["/root/new"]),
            vec![
                (ChangeKind::Deleted, "/root/old".into()),
                (ChangeKind::Added, "/root/new".into())
            ]
        );
    }

    #[test]
    fn an_ambiguous_rename_is_settled_by_the_disk() {
        // FSEvents reports both sides of a rename the same way.
        let rename = EventKind::Modify(ModifyKind::Name(RenameMode::Any));
        let events = [event(rename, &["/root/old"]), event(rename, &["/root/new"])];
        assert_eq!(
            run(&events, &["/root/new"]),
            vec![
                (ChangeKind::Deleted, "/root/old".into()),
                (ChangeKind::Added, "/root/new".into())
            ]
        );
    }

    #[test]
    fn a_change_to_a_file_that_is_gone_is_a_delete() {
        let events = [event(WRITE, &["/root/a"])];
        assert_eq!(
            run(&events, &[]),
            vec![(ChangeKind::Deleted, "/root/a".into())]
        );
    }

    #[test]
    fn excluded_paths_are_dropped() {
        let events = [
            event(WRITE, &["/root/.git/objects/ab/cd"]),
            event(WRITE, &["/root/node_modules/x/index.js"]),
            event(WRITE, &["/root/src/a.ts"]),
        ];
        assert_eq!(
            run_excluding(
                &events,
                &[
                    "/root/.git/objects/ab/cd",
                    "/root/node_modules/x/index.js",
                    "/root/src/a.ts"
                ],
                &["**/.git/objects/**", "**/node_modules/*/**"]
            ),
            vec![(ChangeKind::Changed, "/root/src/a.ts".into())]
        );
    }

    #[test]
    fn watches_a_real_folder() {
        use tempfile::tempdir;
        let dir = tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut debouncer = new_debouncer(
            Duration::from_millis(50),
            None,
            move |result: DebounceEventResult| {
                if let Ok(events) = result {
                    let _ = tx.send(events.into_iter().map(|e| e.event).collect::<Vec<_>>());
                }
            },
        )
        .unwrap();
        debouncer.watch(&root, RecursiveMode::Recursive).unwrap();
        // FSEvents needs a moment before it reports anything.
        std::thread::sleep(Duration::from_millis(300));
        std::fs::write(root.join("new.txt"), "x").unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let mut seen = Vec::new();
        while std::time::Instant::now() < deadline {
            if let Ok(events) = rx.recv_timeout(Duration::from_millis(200)) {
                seen.extend(changes(&events, &root, &GlobSet::empty(), |p| p.exists()));
                if seen.iter().any(|c| c.path.ends_with("new.txt")) {
                    break;
                }
            }
        }
        let change = seen
            .iter()
            .find(|c| c.path.ends_with("new.txt"))
            .expect("an event for new.txt");
        assert_ne!(change.kind, ChangeKind::Deleted);
    }
}
