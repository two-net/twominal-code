//! The file index behind Quick Open (SRS WB-6): every file of a folder,
//! listed as VS Code lists them (ignore files and exclude settings
//! honoured, hidden files included, symbolic links followed), and fuzzy
//! matched with `nucleo-matcher`.
//!
//! An index is built in the background when a window opens it. Watcher
//! changes keep it current: deleted files leave at once; added files join
//! at once and mark it stale, so the next query rebuilds it in the
//! background to apply ignore files to them.

use super::error::{Error, Result};
use super::globs::{relative, ExcludeSpec, Excludes};
use super::watch::{Change, ChangeKind};
use ignore::{WalkBuilder, WalkState};
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::{Runtime, State, WebviewWindow};

/// Beyond this many files a folder is listed only in part.
const MAX_FILES: usize = 500_000;
/// How long a query waits for a first build before answering with what there is.
const FIRST_BUILD_WAIT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexOptions {
    #[serde(default)]
    pub excludes: Vec<ExcludeSpec>,
    /// `search.useIgnoreFiles`: `.gitignore` and `.ignore`.
    #[serde(default = "yes")]
    pub use_ignore_files: bool,
    /// `search.useGlobalIgnoreFiles`.
    #[serde(default)]
    pub use_global_ignore_files: bool,
    /// `search.useParentIgnoreFiles`.
    #[serde(default)]
    pub use_parent_ignore_files: bool,
    /// `search.followSymlinks`.
    #[serde(default = "yes")]
    pub follow_symlinks: bool,
}

fn yes() -> bool {
    true
}

#[derive(Default)]
struct Files {
    /// Paths relative to the root, with `/`.
    list: Vec<String>,
    built: bool,
    building: bool,
    stale: bool,
    /// More than `MAX_FILES`.
    truncated: bool,
}

struct Index {
    root: PathBuf,
    options: IndexOptions,
    files: Mutex<Files>,
    built: Condvar,
}

impl Index {
    fn new(root: PathBuf, options: IndexOptions) -> Arc<Self> {
        Arc::new(Self {
            root,
            options,
            files: Mutex::new(Files::default()),
            built: Condvar::new(),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Files> {
        self.files.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Starts a build on another thread unless one is running.
    fn rebuild(self: &Arc<Self>) {
        {
            let mut files = self.lock();
            if files.building {
                return;
            }
            files.building = true;
            files.stale = false;
        }
        let index = self.clone();
        std::thread::spawn(move || {
            let (list, truncated) = walk(&index.root, &index.options);
            let mut files = index.lock();
            files.list = list;
            files.truncated = truncated;
            files.built = true;
            files.building = false;
            index.built.notify_all();
        });
    }

    fn wait_for_first_build(&self) {
        let files = self.lock();
        let _unused = self
            .built
            .wait_timeout_while(files, FIRST_BUILD_WAIT, |f| !f.built)
            .unwrap_or_else(|e| e.into_inner());
    }

    fn apply(self: &Arc<Self>, changes: &[Change]) {
        let excludes = Excludes::new(&self.options.excludes);
        let mut stale = false;
        {
            let mut files = self.lock();
            for change in changes {
                let path = Path::new(&change.path);
                let Some(rel) = relative(path, &self.root).filter(|r| !r.is_empty()) else {
                    continue;
                };
                match change.kind {
                    ChangeKind::Deleted => {
                        let prefix = format!("{rel}/");
                        files.list.retain(|f| *f != rel && !f.starts_with(&prefix));
                    }
                    ChangeKind::Added => {
                        if path.is_dir() {
                            stale = true;
                        } else if path.is_file() && !excludes.is_excluded(&rel, path) {
                            if !files.list.contains(&rel) {
                                files.list.push(rel);
                            }
                            // Ignore files may still hide it.
                            stale |= self.options.use_ignore_files;
                        }
                    }
                    ChangeKind::Changed => {}
                }
            }
            files.stale |= stale;
        }
    }
}

/// Lists the files under `root`. Returns them and whether the list stopped
/// at `MAX_FILES`.
fn walk(root: &Path, options: &IndexOptions) -> (Vec<String>, bool) {
    let excludes = Arc::new(Excludes::new(&options.excludes));
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .require_git(false)
        .git_ignore(options.use_ignore_files)
        .git_exclude(options.use_ignore_files)
        .ignore(options.use_ignore_files)
        .git_global(options.use_ignore_files && options.use_global_ignore_files)
        .parents(options.use_ignore_files && options.use_parent_ignore_files)
        .follow_links(options.follow_symlinks);
    let filter_root = root.to_path_buf();
    let filter_excludes = excludes.clone();
    builder.filter_entry(move |entry| {
        if entry.depth() == 0 {
            return true;
        }
        match relative(entry.path(), &filter_root) {
            Some(rel) => !filter_excludes.is_excluded(&rel, entry.path()),
            None => true,
        }
    });
    let found = Mutex::new(Vec::new());
    let truncated = std::sync::atomic::AtomicBool::new(false);
    builder.build_parallel().run(|| {
        Box::new(|entry| {
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                return WalkState::Continue;
            }
            let Some(rel) = relative(entry.path(), root) else {
                return WalkState::Continue;
            };
            let mut found = found.lock().unwrap_or_else(|e| e.into_inner());
            if found.len() >= MAX_FILES {
                truncated.store(true, std::sync::atomic::Ordering::Relaxed);
                return WalkState::Quit;
            }
            found.push(rel);
            WalkState::Continue
        })
    });
    let mut list = found.into_inner().unwrap_or_else(|e| e.into_inner());
    list.sort_unstable();
    (list, truncated.into_inner())
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileMatch {
    /// Relative to the root, with `/`.
    pub path: String,
    pub score: u32,
    /// Matched characters as `[start, end)` UTF-16 ranges of `path`.
    pub ranges: Vec<(u32, u32)>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub matches: Vec<FileMatch>,
    /// The index was still being built, or stopped at its limit.
    pub incomplete: bool,
}

fn basename_start(path: &str) -> usize {
    path.rfind('/').map_or(0, |i| i + 1)
}

/// How a file ranks: score, then shorter path, then list order.
type Rank = (u32, Reverse<usize>, Reverse<usize>);

/// The best `limit` files for `query`, by fuzzy score. A match in the file
/// name counts double, as in VS Code, where the name outranks the folder.
pub fn query(files: &[String], query: &str, limit: usize) -> Vec<FileMatch> {
    let query = query.replace('\\', "/");
    let pattern = Pattern::parse(&query, CaseMatching::Smart, Normalization::Smart);
    if pattern.atoms.is_empty() || limit == 0 {
        return Vec::new();
    }
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let mut buf = Vec::new();
    // Min-heap of the best so far.
    let mut best: BinaryHeap<Reverse<Rank>> = BinaryHeap::new();
    for (i, path) in files.iter().enumerate() {
        let Some(path_score) = pattern.score(Utf32Str::new(path, &mut buf), &mut matcher) else {
            continue;
        };
        let name = &path[basename_start(path)..];
        let name_score = pattern
            .score(Utf32Str::new(name, &mut buf), &mut matcher)
            .unwrap_or(0);
        let key = (path_score + 2 * name_score, Reverse(path.len()), Reverse(i));
        if best.len() < limit {
            best.push(Reverse(key));
        } else if best.peek().is_some_and(|Reverse(worst)| key > *worst) {
            best.pop();
            best.push(Reverse(key));
        }
    }
    let mut ranked: Vec<_> = best.into_iter().map(|Reverse(k)| k).collect();
    ranked.sort_unstable_by(|a, b| b.cmp(a));
    ranked
        .into_iter()
        .map(|(score, _, Reverse(i))| {
            let path = &files[i];
            FileMatch {
                path: path.clone(),
                score,
                ranges: highlight(&pattern, &mut matcher, path),
            }
        })
        .collect()
}

/// Where `pattern` matches `path`: in the file name if it matches there,
/// else anywhere in the path.
fn highlight(pattern: &Pattern, matcher: &mut Matcher, path: &str) -> Vec<(u32, u32)> {
    let mut buf = Vec::new();
    let mut indices = Vec::new();
    let start = basename_start(path);
    let name = &path[start..];
    let offset = path[..start].chars().count() as u32;
    if pattern
        .indices(Utf32Str::new(name, &mut buf), matcher, &mut indices)
        .is_some()
    {
        for index in &mut indices {
            *index += offset;
        }
    } else {
        indices.clear();
        pattern.indices(Utf32Str::new(path, &mut buf), matcher, &mut indices);
    }
    indices.sort_unstable();
    indices.dedup();
    // Character indices to UTF-16 ranges, merging neighbours.
    let mut utf16 = Vec::with_capacity(path.chars().count() + 1);
    let mut offset16 = 0u32;
    for c in path.chars() {
        utf16.push(offset16);
        offset16 += c.len_utf16() as u32;
    }
    utf16.push(offset16);
    let mut ranges: Vec<(u32, u32)> = Vec::new();
    for &index in &indices {
        let (Some(&start), Some(&end)) = (utf16.get(index as usize), utf16.get(index as usize + 1))
        else {
            continue;
        };
        match ranges.last_mut() {
            Some(last) if last.1 == start => last.1 = end,
            _ => ranges.push((start, end)),
        }
    }
    ranges
}

/// The indexes of every window, by window label and root.
#[derive(Default)]
pub struct FileIndexes(Mutex<HashMap<(String, PathBuf), Arc<Index>>>);

impl FileIndexes {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<(String, PathBuf), Arc<Index>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn get(&self, label: &str, root: &Path) -> Result<Arc<Index>> {
        self.lock()
            .get(&(label.to_owned(), root.to_path_buf()))
            .cloned()
            .ok_or_else(|| Error::invalid(format!("no file index for {}", root.display())))
    }

    pub fn window_destroyed(&self, label: &str) {
        self.lock().retain(|(l, _), _| l != label);
    }
}

/// Starts indexing `root` for this window, replacing any index it had for
/// it (when the settings it depends on change).
#[tauri::command]
pub fn file_index_open<R: Runtime>(
    window: WebviewWindow<R>,
    indexes: State<'_, FileIndexes>,
    root: PathBuf,
    options: IndexOptions,
) {
    let index = Index::new(root.clone(), options);
    index.rebuild();
    indexes
        .lock()
        .insert((window.label().to_owned(), root), index);
}

#[tauri::command]
pub fn file_index_close<R: Runtime>(
    window: WebviewWindow<R>,
    indexes: State<'_, FileIndexes>,
    root: PathBuf,
) {
    indexes.lock().remove(&(window.label().to_owned(), root));
}

/// Applies watcher changes under `root`.
#[tauri::command]
pub fn file_index_changes<R: Runtime>(
    window: WebviewWindow<R>,
    indexes: State<'_, FileIndexes>,
    root: PathBuf,
    changes: Vec<Change>,
) -> Result<()> {
    indexes.get(window.label(), &root)?.apply(&changes);
    Ok(())
}

#[tauri::command]
pub async fn file_index_query<R: Runtime>(
    window: WebviewWindow<R>,
    indexes: State<'_, FileIndexes>,
    root: PathBuf,
    query: String,
    limit: usize,
) -> Result<QueryResult> {
    let index = indexes.get(window.label(), &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        index.wait_for_first_build();
        let (result, stale) = {
            let files = index.lock();
            (
                QueryResult {
                    matches: self::query(&files.list, &query, limit),
                    incomplete: !files.built || files.building || files.truncated,
                },
                files.stale,
            )
        };
        if stale {
            index.rebuild();
        }
        result
    })
    .await
    .map_err(|e| Error::new("EIO", e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn files(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|p| p.to_string()).collect()
    }

    #[test]
    fn file_names_outrank_folders() {
        let list = files(&["main/other.ts", "src/main.ts", "docs/domain.md"]);
        let found = query(&list, "main", 10);
        assert_eq!(found[0].path, "src/main.ts");
        assert_eq!(found[0].ranges, vec![(4, 8)]);
    }

    #[test]
    fn several_words_match_across_the_path() {
        let list = files(&["src/lib/math.rs", "src/main.rs", "lib/other.rs"]);
        let found = query(&list, "lib math", 10);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, "src/lib/math.rs");
    }

    #[test]
    fn ranges_are_utf16() {
        let list = files(&["😀/ab.txt"]);
        let found = query(&list, "ab", 10);
        // The emoji is two UTF-16 units, plus the slash.
        assert_eq!(found[0].ranges, vec![(3, 5)]);
    }

    #[test]
    fn keeps_the_best_up_to_the_limit() {
        let list: Vec<String> = (0..100).map(|i| format!("f{i}/file{i}.txt")).collect();
        let found = query(&list, "file1", 5);
        assert_eq!(found.len(), 5);
        assert!(found.windows(2).all(|w| w[0].score >= w[1].score));
    }

    #[test]
    fn walks_with_ignore_files_and_excludes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("target/debug")).unwrap();
        fs::create_dir_all(root.join("node_modules/x")).unwrap();
        fs::write(root.join(".gitignore"), "target/\n").unwrap();
        fs::write(root.join("src/main.rs"), "").unwrap();
        fs::write(root.join(".env.example"), "").unwrap();
        fs::write(root.join("target/debug/app"), "").unwrap();
        fs::write(root.join("node_modules/x/index.js"), "").unwrap();
        let options = IndexOptions {
            excludes: vec![ExcludeSpec {
                pattern: "**/node_modules".into(),
                when: None,
            }],
            use_ignore_files: true,
            follow_symlinks: true,
            ..Default::default()
        };
        let (list, truncated) = walk(root, &options);
        assert!(!truncated);
        assert_eq!(list, files(&[".env.example", ".gitignore", "src/main.rs"]));
        let options = IndexOptions {
            use_ignore_files: false,
            ..options
        };
        let (list, _) = walk(root, &options);
        assert!(list.contains(&"target/debug/app".to_string()));
    }

    #[test]
    fn changes_keep_the_index_current() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        fs::create_dir_all(root.join("a")).unwrap();
        fs::write(root.join("a/one.txt"), "").unwrap();
        let index = Index::new(root.clone(), IndexOptions::default());
        index.rebuild();
        index.wait_for_first_build();
        fs::write(root.join("two.txt"), "").unwrap();
        index.apply(&[Change {
            kind: ChangeKind::Added,
            path: root.join("two.txt").display().to_string(),
        }]);
        assert!(index.lock().list.contains(&"two.txt".to_string()));
        index.apply(&[Change {
            kind: ChangeKind::Deleted,
            path: root.join("a").display().to_string(),
        }]);
        assert_eq!(index.lock().list, files(&["two.txt"]));
    }
}
