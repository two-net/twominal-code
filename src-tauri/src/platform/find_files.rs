//! Finding files by their names for extensions (`workspace.findFiles`, SRS
//! EXT-6). Unlike quick open, this does not heed ignore files.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;

use ignore::WalkState;

use super::error::{Error, Result};
use super::fs::blocking;
use super::globs::{glob_set, relative};
use super::walk::{builder, WalkOptions};

/// The files in `root` that `include` matches, at most `limit`.
fn find(root: &Path, include: &str, options: &WalkOptions, limit: usize) -> Vec<PathBuf> {
    let wanted = glob_set(&[include.to_owned()]);
    let (found, files) = mpsc::channel();
    let count = AtomicUsize::new(0);
    builder(root, options).build_parallel().run(|| {
        let (found, wanted, count) = (found.clone(), &wanted, &count);
        Box::new(move |entry| {
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                return WalkState::Continue;
            }
            let is_wanted = relative(entry.path(), root).is_some_and(|path| wanted.is_match(path));
            if is_wanted {
                if count.fetch_add(1, Ordering::Relaxed) >= limit {
                    return WalkState::Quit;
                }
                let _ = found.send(entry.into_path());
            }
            WalkState::Continue
        })
    });
    drop(found);
    let mut files: Vec<_> = files.into_iter().collect();
    files.sort();
    files
}

#[tauri::command]
pub async fn find_files(
    root: PathBuf,
    include: String,
    options: WalkOptions,
    limit: Option<usize>,
) -> Result<Vec<PathBuf>> {
    if !root.is_absolute() {
        return Err(Error::invalid("the folder to look in must be absolute"));
    }
    blocking(move || Ok(find(&root, &include, &options, limit.unwrap_or(usize::MAX)))).await
}

#[cfg(test)]
mod tests {
    use super::super::globs::ExcludeSpec;
    use super::*;

    #[test]
    fn finds_by_glob_without_what_is_excluded() {
        let root = std::env::temp_dir().join(format!("twominal-find-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for path in ["a.ts", "src/b.ts", "src/c.js", "out/d.ts", ".hidden/e.ts"] {
            let path = root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "").unwrap();
        }
        std::fs::write(root.join(".gitignore"), "src/\n").unwrap();
        let options = WalkOptions {
            excludes: vec![ExcludeSpec {
                pattern: "**/out".into(),
                when: None,
            }],
            ..Default::default()
        };
        let names = |include: &str, limit: usize| -> Vec<String> {
            find(&root, include, &options, limit)
                .iter()
                .map(|path| relative(path, &root).unwrap())
                .collect()
        };
        assert_eq!(names("**/*.ts", 10), [".hidden/e.ts", "a.ts", "src/b.ts"]);
        assert_eq!(names("*.ts", 10), ["a.ts"]);
        assert_eq!(names("{src,out}/**", 10), ["src/b.ts", "src/c.js"]);
        assert_eq!(names("**/*", 2).len(), 2);
        std::fs::remove_dir_all(root).unwrap();
    }
}
