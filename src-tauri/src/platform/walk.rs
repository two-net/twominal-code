//! Walking a folder as VS Code's file and text search do: hidden files
//! included, ignore files and exclude settings honoured as the `search.*`
//! settings say, symbolic links followed.

use super::globs::{relative, ExcludeSpec, Excludes};
use ignore::WalkBuilder;
use serde::Deserialize;
use std::path::Path;
use std::sync::Arc;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkOptions {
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

/// A walker over `root` that leaves out what `options` exclude.
pub fn builder(root: &Path, options: &WalkOptions) -> WalkBuilder {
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
    let root = root.to_path_buf();
    builder.filter_entry(move |entry| {
        if entry.depth() == 0 {
            return true;
        }
        match relative(entry.path(), &root) {
            Some(rel) => !excludes.is_excluded(&rel, entry.path()),
            None => true,
        }
    });
    builder
}
