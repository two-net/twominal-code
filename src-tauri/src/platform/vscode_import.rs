//! Finding VS Code's settings to import (SRS WB-15): the user folders of VS
//! Code, VS Code Insiders and VSCodium on this machine, and what each holds
//! (settings.json, keybindings.json, snippets). Reading and merging is the
//! workbench's; this only finds the files.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// One editor's user folder that has something to import.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportSource {
    /// "code", "insiders" or "vscodium".
    pub id: String,
    pub name: String,
    pub user_dir: String,
    pub settings: Option<String>,
    pub keybindings: Option<String>,
    /// Snippet files: `<language>.json` and `*.code-snippets`.
    pub snippets: Vec<String>,
}

/// Where each editor keeps its data, under the OS's application-data folder.
const EDITORS: [(&str, &str, &str); 3] = [
    ("code", "VS Code", "Code"),
    ("insiders", "VS Code Insiders", "Code - Insiders"),
    ("vscodium", "VSCodium", "VSCodium"),
];

/// The application-data folder each editor's folder is in: `~/Library/Application
/// Support` on macOS, `%APPDATA%` on Windows, `$XDG_CONFIG_HOME` or `~/.config` on Linux.
fn data_root(home: Option<&Path>) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        return home.map(|h| h.join("Library").join("Application Support"));
    }
    if cfg!(windows) {
        return std::env::var_os("APPDATA").map(PathBuf::from);
    }
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| home.map(|h| h.join(".config")))
}

fn file(path: PathBuf) -> Option<String> {
    path.is_file().then(|| path.to_string_lossy().into_owned())
}

/// The editors under `root` with a settings, keybindings or snippets file.
pub fn find_sources(root: &Path) -> Vec<ImportSource> {
    EDITORS
        .iter()
        .filter_map(|(id, name, folder)| {
            let user = root.join(folder).join("User");
            if !user.is_dir() {
                return None;
            }
            let mut snippets: Vec<String> = std::fs::read_dir(user.join("snippets"))
                .into_iter()
                .flatten()
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.is_file()
                        && p.extension()
                            .is_some_and(|e| e == "json" || e == "code-snippets")
                })
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            snippets.sort();
            let source = ImportSource {
                id: (*id).to_owned(),
                name: (*name).to_owned(),
                user_dir: user.to_string_lossy().into_owned(),
                settings: file(user.join("settings.json")),
                keybindings: file(user.join("keybindings.json")),
                snippets,
            };
            (source.settings.is_some()
                || source.keybindings.is_some()
                || !source.snippets.is_empty())
            .then_some(source)
        })
        .collect()
}

#[tauri::command]
pub async fn vscode_import_sources() -> Vec<ImportSource> {
    tauri::async_runtime::spawn_blocking(|| {
        let home =
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        data_root(home.as_deref())
            .map(|root| find_sources(&root))
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    // WB-15
    #[test]
    fn finds_each_editor_with_something_to_import() {
        let root = tempfile::tempdir().unwrap();
        let code = root.path().join("Code").join("User");
        std::fs::create_dir_all(code.join("snippets")).unwrap();
        std::fs::write(code.join("settings.json"), "{}").unwrap();
        std::fs::write(code.join("keybindings.json"), "[]").unwrap();
        std::fs::write(code.join("snippets").join("rust.json"), "{}").unwrap();
        std::fs::write(code.join("snippets").join("all.code-snippets"), "{}").unwrap();
        std::fs::write(code.join("snippets").join("notes.txt"), "").unwrap();
        // VSCodium with only keybindings; Insiders with an empty User folder.
        let codium = root.path().join("VSCodium").join("User");
        std::fs::create_dir_all(&codium).unwrap();
        std::fs::write(codium.join("keybindings.json"), "[]").unwrap();
        std::fs::create_dir_all(root.path().join("Code - Insiders").join("User")).unwrap();

        let sources = find_sources(root.path());
        assert_eq!(
            sources.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            ["code", "vscodium"]
        );
        let code_source = &sources[0];
        assert_eq!(code_source.name, "VS Code");
        assert!(code_source
            .settings
            .as_deref()
            .unwrap()
            .ends_with("settings.json"));
        assert!(code_source.keybindings.is_some());
        let names: Vec<_> = code_source
            .snippets
            .iter()
            .map(|p| {
                Path::new(p)
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(names, ["all.code-snippets", "rust.json"]);
        assert_eq!(sources[1].settings, None);
        assert!(sources[1].snippets.is_empty());
    }

    #[test]
    fn nothing_when_no_editor_is_installed() {
        let root = tempfile::tempdir().unwrap();
        assert!(find_sources(root.path()).is_empty());
    }
}
