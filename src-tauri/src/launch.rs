//! Turns the app's command line into the paths to open.
//!
//! The same parser serves the first launch (`std::env::args`) and launches
//! forwarded by the single-instance plugin, which hand over the second
//! process's argv and working directory. `twc` always passes `-- <absolute
//! paths>`, but the app also accepts `twominal-code <paths>` started by hand.

use std::path::{Path, PathBuf};

/// Returns the paths named on the command line, made absolute against `cwd`.
///
/// `argv[0]` is the executable and is skipped. Options before `--` are ignored
/// (including the `-psn_…` argument that older macOS versions add); every
/// argument after `--` is a path.
pub fn parse(argv: &[String], cwd: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let mut only_paths = false;
    for arg in argv.iter().skip(1) {
        if !only_paths {
            if arg == "--" {
                only_paths = true;
                continue;
            }
            if arg.starts_with('-') {
                continue;
            }
        }
        if !arg.is_empty() {
            paths.push(cwd.join(arg));
        }
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(args: &[&str]) -> Vec<String> {
        std::iter::once("twominal-code")
            .chain(args.iter().copied())
            .map(String::from)
            .collect()
    }

    #[test]
    fn no_arguments_means_no_paths() {
        assert!(parse(&argv(&[]), Path::new("/work")).is_empty());
    }

    #[test]
    fn relative_paths_resolve_against_cwd() {
        assert_eq!(
            parse(&argv(&["src", "README.md"]), Path::new("/work/project")),
            vec![
                PathBuf::from("/work/project/src"),
                PathBuf::from("/work/project/README.md")
            ]
        );
    }

    #[test]
    fn absolute_paths_are_kept() {
        assert_eq!(
            parse(&argv(&["--", "/abs/folder"]), Path::new("/work")),
            vec![PathBuf::from("/abs/folder")]
        );
    }

    #[test]
    fn options_before_double_dash_are_ignored() {
        assert_eq!(
            parse(&argv(&["-psn_0_12345", "--verbose", "a"]), Path::new("/w")),
            vec![PathBuf::from("/w/a")]
        );
    }

    #[test]
    fn arguments_after_double_dash_are_paths() {
        assert_eq!(
            parse(&argv(&["--", "-dash-file", "--"]), Path::new("/w")),
            vec![PathBuf::from("/w/-dash-file"), PathBuf::from("/w/--")]
        );
    }

    #[test]
    fn empty_arguments_are_skipped() {
        assert!(parse(&argv(&["--", ""]), Path::new("/w")).is_empty());
    }
}
