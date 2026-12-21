//! Watches workspace folders and tells the window what changed.
//!
//! One recursive watch per folder, debounced. Each batch of events becomes a
//! list of changes, one per path (added, changed or deleted), checked against
//! the disk, and goes to the webview over a channel. Paths matching the
//! `files.watcherExclude` globs are dropped here, before they cross IPC.
//!
//! The debouncer keeps no file IDs (`NoCache`). With them, on macOS and
//! Windows, it read every entry under the folder before the watch began,
//! `node_modules` and `target` included, and again for each new folder and
//! after each rescan: seconds in a project, 20 seconds in a folder of
//! projects, all of it while the window waited at "Opening the workspace".
//! The IDs only pair the two sides of a rename, and `changes` tells either
//! side from the disk.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use super::globs::{glob_set, relative};
use globset::GlobSet;
use notify_debouncer_full::notify::event::{ModifyKind, RenameMode};
use notify_debouncer_full::notify::{Event, EventKind, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{
    new_debouncer_opt, Config, DebounceEventHandler, DebounceEventResult, Debouncer, NoCache,
};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{Manager, Runtime, State, WebviewWindow};

use super::error::{Error, Result};

const DEBOUNCE: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Added,
    Changed,
    Deleted,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Change {
    pub kind: ChangeKind,
    pub path: String,
}

type Watcher = Debouncer<RecommendedWatcher, NoCache>;

/// A debouncer that starts at once, however large the folder.
fn debouncer(timeout: Duration, handler: impl DebounceEventHandler) -> Result<Watcher> {
    new_debouncer_opt(Config::default().with_timeout(timeout), handler, NoCache)
        .map_err(|e| Error::new("EIO", e.to_string()))
}

/// The running watches, by window and the window's own id for each. `None`
/// while it starts.
#[derive(Default)]
pub struct Watchers {
    inner: Mutex<HashMap<(String, u32), Option<Watcher>>>,
}

impl Watchers {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<(String, u32), Option<Watcher>>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Keeps what `start` gives, unless the window closes meanwhile.
    fn keep(&self, key: (String, u32), start: impl FnOnce() -> Result<Watcher>) -> Result<()> {
        self.lock().insert(key.clone(), None);
        let started = start();
        let mut watchers = self.lock();
        match started {
            Ok(watcher) => {
                if let Some(place) = watchers.get_mut(&key) {
                    *place = Some(watcher);
                }
                Ok(())
            }
            Err(err) => {
                watchers.remove(&key);
                Err(err)
            }
        }
    }

    /// Stops every watch of a window that has closed.
    pub fn window_destroyed(&self, label: &str) {
        self.lock().retain(|(window, _), _| window != label);
    }
}

/// Starts watching `path`, with `recursive` everything under it, too. Changes
/// arrive on `channel` as batches; `id` names this watch for `watch_stop`.
///
/// On Linux this first walks the folders under `path`, as inotify watches each
/// one on its own, which can take a second in a large one. So it must not run
/// on the main thread, where no window could draw meanwhile (SRS PERF-1).
#[tauri::command]
pub async fn watch_start<R: Runtime>(
    window: WebviewWindow<R>,
    id: u32,
    path: PathBuf,
    excludes: Vec<String>,
    recursive: bool,
    channel: Channel<Vec<Change>>,
) -> Result<()> {
    let key = (window.label().to_owned(), id);
    tauri::async_runtime::spawn_blocking(move || {
        window
            .state::<Watchers>()
            .keep(key, || start(&path, &excludes, recursive, channel))
    })
    .await
    .map_err(|e| Error::new("EIO", e.to_string()))?
}

fn start(
    path: &Path,
    excludes: &[String],
    recursive: bool,
    channel: Channel<Vec<Change>>,
) -> Result<Watcher> {
    let exclude = glob_set(excludes);
    let root = path.to_path_buf();
    let mut debouncer = debouncer(DEBOUNCE, move |result: DebounceEventResult| match result {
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
    })?;
    let mode = if recursive {
        RecursiveMode::Recursive
    } else {
        RecursiveMode::NonRecursive
    };
    debouncer
        .watch(path, mode)
        .map_err(|e| Error::new("EIO", format!("cannot watch {}: {e}", path.display())))?;
    Ok(debouncer)
}

#[tauri::command]
pub fn watch_stop<R: Runtime>(window: WebviewWindow<R>, watchers: State<'_, Watchers>, id: u32) {
    watchers.lock().remove(&(window.label().to_owned(), id));
}

fn excluded(path: &Path, root: &Path, exclude: &GlobSet) -> bool {
    match relative(path, root) {
        Some(relative) => exclude.is_match(relative.as_str()),
        None => exclude.is_match(path),
    }
}

/// Turns a batch of events into one change per path.
///
/// Events for the same path merge: deleted then added is a change, and what
/// was added stays added. The result is then checked against the disk
/// (`exists`), because the events of a rename or an atomic save do not always
/// say which side is which.
///
/// What is gone is always told as deleted, also when it was added in the same
/// batch. FSEvents repeats the creation of a young file when it is deleted or
/// moved away, so the window may well know it.
pub fn changes(
    events: &[Event],
    root: &Path,
    exclude: &GlobSet,
    exists: impl Fn(&Path) -> bool,
) -> Vec<Change> {
    let mut order: Vec<PathBuf> = Vec::new();
    let mut merged: HashMap<PathBuf, ChangeKind> = HashMap::new();
    let mut record = |path: &Path, kind: ChangeKind| {
        if excluded(path, root, exclude) {
            return;
        }
        merged
            .entry(path.to_path_buf())
            .and_modify(|known| {
                *known = match (*known, kind) {
                    (ChangeKind::Added, _) => ChangeKind::Added,
                    (ChangeKind::Deleted, ChangeKind::Added) => ChangeKind::Changed,
                    (_, kind) => kind,
                }
            })
            .or_insert_with(|| {
                order.push(path.to_path_buf());
                kind
            });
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
        .map(|path| Change {
            kind: match (merged[&path], exists(&path)) {
                (_, false) => ChangeKind::Deleted,
                (ChangeKind::Deleted, true) => ChangeKind::Changed,
                (kind, true) => kind,
            },
            path: path.to_string_lossy().into_owned(),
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

    fn watcher() -> Result<Watcher> {
        debouncer(DEBOUNCE, |_: DebounceEventResult| {})
    }

    #[test]
    fn a_watch_is_kept_until_its_window_closes() {
        let watchers = Watchers::default();
        let key = |id| ("w1".to_owned(), id);
        watchers.keep(key(1), watcher).unwrap();
        assert!(watchers.lock()[&key(1)].is_some());
        // It closes while another one starts.
        watchers
            .keep(key(2), || {
                watchers.window_destroyed("w1");
                watcher()
            })
            .unwrap();
        assert!(watchers.lock().is_empty());
        assert!(watchers.keep(key(3), || Err(Error::invalid("no"))).is_err());
        assert!(watchers.lock().is_empty());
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
    fn a_file_that_is_gone_is_deleted_even_if_it_was_created_just_now() {
        // FSEvents tells of the creation once more when a young file goes.
        let rename = EventKind::Modify(ModifyKind::Name(RenameMode::Any));
        for gone in [rename, REMOVE] {
            let events = [event(CREATE, &["/root/a"]), event(gone, &["/root/a"])];
            assert_eq!(
                run(&events, &[]),
                vec![(ChangeKind::Deleted, "/root/a".into())]
            );
        }
    }

    #[test]
    fn a_new_file_removed_and_made_again_is_added() {
        let events = [
            event(CREATE, &["/root/a"]),
            event(REMOVE, &["/root/a"]),
            event(CREATE, &["/root/a"]),
        ];
        assert_eq!(
            run(&events, &["/root/a"]),
            vec![(ChangeKind::Added, "/root/a".into())]
        );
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

    /// Something to do in a folder, and what the watcher may tell of it.
    type Step = (fn(&Path), &'static [ChangeKind]);

    /// Does each step in a real folder, and waits after it until the watcher
    /// tells what is expected of `new.txt`.
    fn told(steps: &[Step]) -> bool {
        use tempfile::tempdir;
        let dir = tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap().join("root");
        std::fs::create_dir(&root).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut debouncer = debouncer(
            Duration::from_millis(50),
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
        steps.iter().all(|(act, expected)| {
            act(&root);
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            while std::time::Instant::now() < deadline {
                let Ok(events) = rx.recv_timeout(Duration::from_millis(200)) else {
                    continue;
                };
                if changes(&events, &root, &GlobSet::empty(), |p| p.exists())
                    .iter()
                    .any(|c| c.path.ends_with("new.txt") && expected.contains(&c.kind))
                {
                    return true;
                }
            }
            false
        })
    }

    #[test]
    fn watches_a_real_folder() {
        assert!(told(&[
            (
                |root| std::fs::write(root.join("new.txt"), "x").unwrap(),
                &[ChangeKind::Added, ChangeKind::Changed],
            ),
            // A rename inside the folder: no file IDs pair its two sides, and
            // each side is told for itself.
            (
                |root| std::fs::rename(root.join("new.txt"), root.join("old.txt")).unwrap(),
                &[ChangeKind::Deleted],
            ),
            (
                |root| std::fs::rename(root.join("old.txt"), root.join("new.txt")).unwrap(),
                &[ChangeKind::Added],
            ),
            // As when it goes to the trash, soon after it was made.
            (
                |root| std::fs::rename(root.join("new.txt"), root.with_file_name("gone")).unwrap(),
                &[ChangeKind::Deleted],
            ),
        ]));
    }
}
