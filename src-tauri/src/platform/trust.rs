//! The folders whose authors the user trusts (SRS EXT-10, SEC-2), in
//! `<data>/trust.json`. What an untrusted folder may not do is for the web
//! view (src/workbench/trust/); this keeps the list, for all windows.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::error::{Error, Result};
use super::fs::{atomic_write, blocking};
use super::paths::AppPaths;

const CHANGED_EVENT: &str = "trust-changed";

#[derive(Debug, Default, Serialize, Deserialize)]
struct Trusted {
    /// A folder in the list stands for everything inside it. A workspace
    /// file can be here, too.
    #[serde(default)]
    folders: BTreeSet<String>,
}

/// Held while the file is read and written.
#[derive(Default)]
pub struct Trust(Mutex<()>);

/// A file that cannot be read is an error: then nothing is trusted, and the
/// list is not written over.
fn read(file: &Path) -> Result<Trusted> {
    match std::fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| Error::new("EINVAL", format!("cannot read {}: {e}", file.display()))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Trusted::default()),
        Err(e) => Err(e.into()),
    }
}

fn change(file: &Path, add: Vec<String>, remove: &[String]) -> Result<()> {
    if add.iter().any(|path| !Path::new(path).is_absolute()) {
        return Err(Error::invalid("only an absolute path can be trusted"));
    }
    let mut trusted = read(file)?;
    trusted.folders.retain(|path| !remove.contains(path));
    trusted.folders.extend(add);
    let text =
        serde_json::to_vec_pretty(&trusted).map_err(|e| Error::new("EINVAL", e.to_string()))?;
    atomic_write(file, &text)?;
    Ok(())
}

#[tauri::command]
pub async fn trust_list<R: Runtime>(app: AppHandle<R>) -> Result<BTreeSet<String>> {
    blocking(move || {
        let _held = app
            .state::<Trust>()
            .inner()
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        Ok(read(&app.state::<AppPaths>().data_dir.join("trust.json"))?.folders)
    })
    .await
}

/// Adds paths to the list and removes others, and tells every window.
#[tauri::command]
pub async fn trust_change<R: Runtime>(
    app: AppHandle<R>,
    add: Vec<String>,
    remove: Vec<String>,
) -> Result<()> {
    blocking(move || {
        {
            let trust = app.state::<Trust>();
            let _held = trust.0.lock().unwrap_or_else(|e| e.into_inner());
            change(
                &app.state::<AppPaths>().data_dir.join("trust.json"),
                add,
                &remove,
            )?;
        }
        let _ = app.emit(CHANGED_EVENT, ());
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_a_list() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("trust.json");
        let list = || read(&file).unwrap().folders.into_iter().collect::<Vec<_>>();
        assert!(list().is_empty());
        let (a, b) = if cfg!(windows) {
            ("C:\\a", "C:\\b")
        } else {
            ("/a", "/b")
        };
        change(&file, vec![b.into(), a.into(), a.into()], &[]).unwrap();
        assert_eq!(list(), [a, b]);
        change(&file, vec![], &[a.into(), "/gone".into()]).unwrap();
        assert_eq!(list(), [b]);
        assert_eq!(
            change(&file, vec!["a".into()], &[]).unwrap_err().code,
            "EINVAL"
        );
        std::fs::write(&file, "{ oops").unwrap();
        assert!(read(&file).is_err());
        assert!(change(&file, vec![a.into()], &[]).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{ oops");
    }
}
