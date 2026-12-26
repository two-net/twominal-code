//! Installed VS Code extensions (SRS EXT-2 to EXT-4, SEC-5).
//!
//! - `<data>/extensions/installed.json`: which extensions are installed, which
//!   version, where each came from, and which are disabled everywhere.
//! - `<data>/extensions/<publisher>.<name>-<version>/`: the files of one.
//! - `resources/extensions/<name>/` in the app: those that come with it
//!   (scripts/builtin-extensions.mjs). They can be disabled, not removed.
//!
//! An update unpacks beside the old version and then switches
//! `installed.json`, so a failed one changes nothing, and a window that runs
//! the old version keeps its files until it has started over. Folders that
//! `installed.json` does not name are cleared away once no window uses them.
//!
//! The webview names an extension by its id and version. What is downloaded
//! comes from the registry, read here, and the registry's address from the
//! user's settings: a workspace cannot change it. Whether an extension fits
//! this app is for the webview to say (src/extension-host/manifest/).

mod install;
mod registry;

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};

use super::archive;
use super::busy::Busy;
use super::download;
use super::error::{Error, Result};
use super::fs::{atomic_write, blocking};
use super::paths::{spelled, AppPaths};
use super::session::user_setting;
use install::{Scratch, UNFINISHED};
use registry::{Details, Network, Registry, Results, Server, Versions};

/// Tells every window that the installed extensions changed.
const CHANGED_EVENT: &str = "extensions-changed";
const MAX_DOWNLOAD: u64 = 2 * 1024 * 1024 * 1024;

/// Where an extension came from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Source {
    Registry {
        address: String,
    },
    File,
    /// It comes with the app.
    Builtin,
}

/// One extension in `installed.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    pub id: String,
    pub version: String,
    /// Its folder, beside `installed.json`.
    pub folder: String,
    pub source: Source,
    /// The user takes versions of it that are not final.
    #[serde(default)]
    pub pre_release: bool,
    /// When, in milliseconds since the epoch.
    #[serde(default)]
    pub installed_at: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct List {
    /// By id, in lower case.
    #[serde(default)]
    extensions: BTreeMap<String, Installed>,
    /// Disabled in every workspace, in lower case.
    #[serde(default)]
    disabled: BTreeSet<String>,
}

/// An installed extension, as the webview sees it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extension {
    #[serde(flatten)]
    installed: Installed,
    path: PathBuf,
    /// `package.json`. None if it cannot be read, and `problem` says why.
    manifest: Option<Value>,
    nls: Option<Value>,
    problem: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Extensions_ {
    extensions: Vec<Extension>,
    disabled: BTreeSet<String>,
}

/// What an installation reports while it runs.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Progress {
    Download { received: u64, total: Option<u64> },
    Unpack,
}

#[derive(Default)]
pub struct Extensions {
    /// Held while `installed.json` is read and written.
    list: Mutex<()>,
    busy: Busy,
    /// The folders that each window has loaded extensions from.
    used: Mutex<HashMap<String, HashSet<String>>>,
}

impl Extensions {
    fn change<T>(&self, dir: &Path, change: impl FnOnce(&mut List) -> T) -> Result<T> {
        let _held = self.list.lock().unwrap_or_else(|e| e.into_inner());
        let mut list = read_list(dir)?;
        let result = change(&mut list);
        let text =
            serde_json::to_vec_pretty(&list).map_err(|e| Error::new("EINVAL", e.to_string()))?;
        atomic_write(&dir.join("installed.json"), &text)?;
        Ok(result)
    }

    fn in_use(&self, folder: &str) -> bool {
        self.used
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .any(|folders| folders.contains(folder))
    }

    /// Notes what a window loads. `anew`: it has just started, and uses
    /// nothing from before.
    fn uses(&self, window: &str, folders: impl Iterator<Item = String>, anew: bool) {
        let mut used = self.used.lock().unwrap_or_else(|e| e.into_inner());
        let own = used.entry(window.to_owned()).or_default();
        if anew {
            own.clear();
        }
        own.extend(folders);
    }

    pub fn window_destroyed(&self, label: &str) {
        self.used
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(label);
    }
}

/// A file that is missing lists nothing; one that cannot be read is an
/// error, so that writing it anew does not lose what it says.
fn read_list(dir: &Path) -> Result<List> {
    let file = dir.join("installed.json");
    let mut list: List = match std::fs::read(&file) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| Error::new("EINVAL", format!("cannot read {}: {e}", file.display())))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => List::default(),
        Err(e) => return Err(e.into()),
    };
    // Somebody may have written in it: a folder stays one of ours.
    list.extensions
        .retain(|_, e| super::fs::safe_name(&e.folder));
    Ok(list)
}

/// The extensions that come with the app.
fn builtin(dir: &Path) -> Vec<Extension> {
    let mut found: Vec<Extension> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let read = install::read_folder(&path).ok()?;
            let (id, version) = install::identity(&read.manifest).ok()?;
            Some(Extension {
                installed: Installed {
                    id,
                    version,
                    folder: entry.file_name().to_string_lossy().into_owned(),
                    source: Source::Builtin,
                    pre_release: false,
                    installed_at: 0,
                },
                path,
                manifest: Some(read.manifest),
                nls: read.nls,
                problem: None,
            })
        })
        .collect();
    found.sort_by(|a, b| a.installed.id.cmp(&b.installed.id));
    found
}

fn load(dir: &Path) -> Result<Extensions_> {
    let list = read_list(dir)?;
    let extensions = list
        .extensions
        .into_values()
        .map(|installed| {
            let path = dir.join(&installed.folder);
            let (read, problem) = match install::read_folder(&path) {
                Ok(read) => (Some(read), None),
                Err(e) if e.code == "ENOENT" => (None, Some("its files are gone".to_owned())),
                Err(e) => (None, Some(e.message)),
            };
            let (manifest, nls) = read.map_or((None, None), |r| (Some(r.manifest), r.nls));
            Extension {
                installed,
                path,
                manifest,
                nls,
                problem,
            }
        })
        .collect();
    Ok(Extensions_ {
        extensions,
        disabled: list.disabled,
    })
}

/// Clears away what is neither installed, being installed, nor in use.
fn sweep(dir: &Path, extensions: &Extensions) {
    let _held = extensions.list.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(list) = read_list(dir) else {
        return;
    };
    // An installation has its folder ready before the list names it.
    if extensions.busy.any() {
        return;
    }
    let named: HashSet<&str> = list.extensions.values().map(|e| &*e.folder).collect();
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let folder = entry.file_type().is_ok_and(|t| t.is_dir());
        let removed = if name.starts_with(UNFINISHED) && !folder {
            std::fs::remove_file(entry.path())
        } else if folder && !named.contains(&*name) && !extensions.in_use(&name) {
            std::fs::remove_dir_all(entry.path())
        } else {
            continue;
        };
        if let Err(err) = removed {
            log::warn!("cannot remove {}: {err}", entry.path().display());
        }
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Downloads a version and checks it against the registry's checksum.
fn fetch<S: Server>(
    registry: &Registry<S>,
    details: &Details,
    to: &Path,
    allow_unverified: bool,
    get: impl FnOnce(&str, &Path) -> Result<String>,
) -> Result<()> {
    let expected = registry.checksum(details)?;
    if expected.is_none() && !allow_unverified {
        return Err(Error::new(
            "ENOCHECKSUM",
            format!(
                "the registry has no checksum for {}, so its download cannot be checked",
                details.found.id
            ),
        ));
    }
    let hash = get(&details.download, to)?;
    archive::check(&hash, expected.as_deref())
}

fn folder<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.state::<AppPaths>().data_dir.join("extensions")
}

fn builtin_folder<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let resources = app.path().resource_dir().ok().map(spelled)?;
    Some(resources.join("resources").join("extensions"))
}

fn open_registry<R: Runtime>(app: &AppHandle<R>) -> Result<Registry<Network>> {
    let setting = user_setting(&app.state::<AppPaths>(), registry::SETTING);
    Ok(Registry {
        address: registry::address(setting.as_ref())?,
        server: Network,
    })
}

fn changed<R: Runtime>(app: &AppHandle<R>) {
    sweep(&folder(app), &app.state::<Extensions>());
    let _ = app.emit(CHANGED_EVENT, ());
}

/// Asks the registry. `sort`: relevance, downloadCount, rating or timestamp.
#[tauri::command]
pub async fn extensions_search<R: Runtime>(
    app: AppHandle<R>,
    query: String,
    category: Option<String>,
    sort: String,
    offset: u64,
    size: u64,
) -> Result<Results> {
    blocking(move || open_registry(&app)?.search(&query, category.as_deref(), &sort, offset, size))
        .await
}

/// The versions of an extension that this computer can run, the newest first.
#[tauri::command]
pub async fn extensions_versions<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    offset: u64,
) -> Result<Versions> {
    blocking(move || open_registry(&app)?.versions(&id, offset)).await
}

#[tauri::command]
pub async fn extensions_details<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    version: String,
) -> Result<Details> {
    blocking(move || open_registry(&app)?.details(&id, &version)).await
}

/// A README, a changelog or an icon from the registry, as raw bytes.
#[tauri::command]
pub async fn extensions_asset<R: Runtime>(app: AppHandle<R>, url: String) -> Result<Response> {
    blocking(move || Ok(Response::new(open_registry(&app)?.asset(&url)?))).await
}

/// A picture that a README or a changelog shows, as raw bytes.
#[tauri::command]
pub async fn extensions_picture(url: String) -> Result<Response> {
    blocking(move || Ok(Response::new(registry::picture(&Network, &url)?))).await
}

/// What is installed, and what comes with the app. The window loads
/// extensions from these folders, so they stay until it is closed or asks
/// `anew`.
#[tauri::command]
pub async fn extensions_installed<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    anew: bool,
) -> Result<Extensions_> {
    blocking(move || {
        let dir = folder(&app);
        let extensions = app.state::<Extensions>();
        let found = {
            // Nothing is swept away between reading the list and noting its folders.
            let _held = extensions.list.lock().unwrap_or_else(|e| e.into_inner());
            let mut found = load(&dir)?;
            let folders = found.extensions.iter().map(|e| e.installed.folder.clone());
            extensions.uses(window.label(), folders, anew);
            let own = builtin_folder(&app).map_or_else(Vec::new, |dir| builtin(&dir));
            found.extensions.splice(0..0, own);
            found
        };
        if anew {
            std::thread::spawn(move || sweep(&folder(&app), &app.state::<Extensions>()));
        }
        Ok(found)
    })
    .await
}

/// Installs a version from the registry, or updates to it. Without a
/// checksum in the registry the download cannot be checked, and
/// `allow_unverified` must say that the user was told.
#[tauri::command]
pub async fn extensions_install<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    version: String,
    pre_release: bool,
    allow_unverified: bool,
    progress: Channel<Progress>,
) -> Result<()> {
    blocking(move || {
        let dir = folder(&app);
        let extensions = app.state::<Extensions>();
        {
            let _busy = extensions
                .busy
                .start(&id.to_ascii_lowercase(), "extension")?;
            let registry = open_registry(&app)?;
            let details = registry.details(&id, &version)?;
            let file = Scratch::new(&dir)?;
            fetch(&registry, &details, &file.0, allow_unverified, |url, to| {
                registry::allowed(url)?;
                download::file(url, to, MAX_DOWNLOAD, |received, total| {
                    let _ = progress.send(Progress::Download { received, total });
                })
            })?;
            let _ = progress.send(Progress::Unpack);
            let unpacked = install::unpack(&file.0, &dir, Some((&id, &version)))?;
            let source = Source::Registry {
                address: registry.address,
            };
            extensions.change(&dir, |list| {
                put(
                    list,
                    details.found.id,
                    version.clone(),
                    unpacked,
                    source,
                    pre_release,
                );
            })?;
        }
        log::info!("installed extension {id} {version}");
        changed(&app);
        Ok(())
    })
    .await
}

fn put(
    list: &mut List,
    id: String,
    version: String,
    folder: String,
    source: Source,
    pre_release: bool,
) {
    list.extensions.insert(
        id.to_ascii_lowercase(),
        Installed {
            id,
            version,
            folder,
            source,
            pre_release,
            installed_at: now(),
        },
    );
}

/// The manifest of a VSIX file, to decide whether it can be installed.
#[tauri::command]
pub async fn extensions_read_vsix(path: PathBuf) -> Result<install::Manifest> {
    blocking(move || install::read_vsix(&path)).await
}

/// Installs a VSIX file that the user chose.
#[tauri::command]
pub async fn extensions_install_vsix<R: Runtime>(app: AppHandle<R>, path: PathBuf) -> Result<()> {
    blocking(move || {
        let dir = folder(&app);
        let extensions = app.state::<Extensions>();
        let (id, version) = install::identity(&install::read_vsix(&path)?.manifest)?;
        {
            let _busy = extensions
                .busy
                .start(&id.to_ascii_lowercase(), "extension")?;
            let unpacked = install::unpack(&path, &dir, Some((&id, &version)))?;
            extensions.change(&dir, |list| {
                put(
                    list,
                    id.clone(),
                    version.clone(),
                    unpacked,
                    Source::File,
                    false,
                );
            })?;
        }
        log::info!("installed extension {id} {version} from {}", path.display());
        changed(&app);
        Ok(())
    })
    .await
}

/// Removes an extension. A window that runs it keeps the files until it has
/// started over.
#[tauri::command]
pub async fn extensions_remove<R: Runtime>(app: AppHandle<R>, id: String) -> Result<()> {
    blocking(move || {
        let extensions = app.state::<Extensions>();
        let key = id.to_ascii_lowercase();
        {
            let _busy = extensions.busy.start(&key, "extension")?;
            extensions.change(&folder(&app), |list| {
                list.extensions.remove(&key);
                list.disabled.remove(&key);
            })?;
        }
        log::info!("removed extension {id}");
        changed(&app);
        Ok(())
    })
    .await
}

/// Turns an extension off or on in every workspace.
#[tauri::command]
pub async fn extensions_disable<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    disabled: bool,
) -> Result<()> {
    blocking(move || {
        let key = id.to_ascii_lowercase();
        app.state::<Extensions>().change(&folder(&app), |list| {
            if disabled {
                list.disabled.insert(key);
            } else {
                list.disabled.remove(&key);
            }
        })?;
        changed(&app);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::install::testing::vsix;
    use super::*;
    use sha2::{Digest, Sha256};

    fn install_(dir: &Path, extensions: &Extensions, id: &str, version: &str) -> String {
        let file = dir.join("x.vsix");
        std::fs::write(&file, vsix(id, version)).unwrap();
        let folder = install::unpack(&file, dir, None).unwrap();
        std::fs::remove_file(&file).unwrap();
        extensions
            .change(dir, |list| {
                put(
                    list,
                    id.into(),
                    version.into(),
                    folder.clone(),
                    Source::File,
                    false,
                )
            })
            .unwrap();
        folder
    }

    #[test]
    fn finds_what_comes_with_the_app() {
        let dir = tempfile::tempdir().unwrap();
        for (folder, text) in [
            (
                "rust",
                r#"{"publisher":"vscode","name":"rust","version":"10.0.0"}"#,
            ),
            (
                "bat",
                r#"{"publisher":"vscode","name":"bat","version":"10.0.0"}"#,
            ),
            ("broken", "{"),
        ] {
            std::fs::create_dir(dir.path().join(folder)).unwrap();
            std::fs::write(dir.path().join(folder).join("package.json"), text).unwrap();
        }
        std::fs::write(dir.path().join("LICENSE.txt"), "MIT").unwrap();
        let found = builtin(dir.path());
        let ids: Vec<_> = found.iter().map(|e| &*e.installed.id).collect();
        assert_eq!(ids, ["vscode.bat", "vscode.rust"]);
        assert_eq!(found[0].installed.source, Source::Builtin);
        // Without them the app still starts.
        assert!(builtin(&dir.path().join("missing")).is_empty());
    }

    #[test]
    fn lists_what_is_installed_with_its_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let extensions = Extensions::default();
        assert!(load(dir.path()).unwrap().extensions.is_empty());
        install_(dir.path(), &extensions, "Pub.ext", "1.0.0");
        let gone = install_(dir.path(), &extensions, "pub.gone", "1.0.0");
        std::fs::remove_dir_all(dir.path().join(gone)).unwrap();
        extensions
            .change(dir.path(), |list| list.disabled.insert("pub.ext".into()))
            .unwrap();
        let found = load(dir.path()).unwrap();
        assert!(found.disabled.contains("pub.ext"));
        let [one, gone] = &found.extensions[..] else {
            panic!("{found:?}")
        };
        assert_eq!(one.installed.id, "Pub.ext");
        assert_eq!(one.manifest.as_ref().unwrap()["version"], "1.0.0");
        assert_eq!(gone.problem.as_deref(), Some("its files are gone"));
        // A damaged file is not replaced by an empty one.
        std::fs::write(dir.path().join("installed.json"), "{ oops").unwrap();
        assert!(extensions.change(dir.path(), |_| {}).is_err());
        assert!(load(dir.path()).is_err());
    }

    #[test]
    fn a_folder_in_the_list_stays_in_ours() {
        let dir = tempfile::tempdir().unwrap();
        let entry = |folder: &str| serde_json::json!({ "id": "a.b", "version": "1", "folder": folder, "source": { "kind": "file" } });
        let text =
            serde_json::json!({ "extensions": { "a.b": entry("../../etc"), "a.c": entry("ok") } });
        std::fs::write(dir.path().join("installed.json"), text.to_string()).unwrap();
        let list = read_list(dir.path()).unwrap();
        assert_eq!(list.extensions.keys().collect::<Vec<_>>(), ["a.c"]);
    }

    #[test]
    fn old_versions_go_once_no_window_uses_them() {
        let dir = tempfile::tempdir().unwrap();
        let extensions = Extensions::default();
        let has = |name: &str| dir.path().join(name).exists();
        let old = install_(dir.path(), &extensions, "pub.ext", "1.0.0");
        extensions.uses("w1", [old.clone()].into_iter(), true);
        let new = install_(dir.path(), &extensions, "pub.ext", "2.0.0");
        std::fs::write(dir.path().join(".new-1-1"), "half a download").unwrap();
        std::fs::create_dir(dir.path().join(".new-1-2")).unwrap();
        {
            let _busy = extensions.busy.start("other", "extension").unwrap();
            sweep(dir.path(), &extensions);
            assert!(has(".new-1-1") && has(".new-1-2"));
        }
        sweep(dir.path(), &extensions);
        assert!(has(&old) && has(&new) && has("installed.json"));
        assert!(!has(".new-1-1") && !has(".new-1-2"));
        // The window starts over, with the new version.
        extensions.uses("w1", [new.clone()].into_iter(), true);
        sweep(dir.path(), &extensions);
        assert!(!has(&old) && has(&new));
        // Removed, but still running in a window until it closes.
        extensions
            .change(dir.path(), |list| list.extensions.clear())
            .unwrap();
        sweep(dir.path(), &extensions);
        assert!(has(&new));
        extensions.window_destroyed("w1");
        sweep(dir.path(), &extensions);
        assert!(!has(&new));
    }

    #[test]
    fn a_download_is_checked() {
        use registry::testing::{fake, of};
        let dir = tempfile::tempdir().unwrap();
        let to = dir.path().join("file");
        let body = vsix("pub.ext", "1.0.0");
        let hash = download::hex(&Sha256::digest(&body));
        let published = hash.clone();
        let server = fake(move |url| {
            Some(if url.path().ends_with(".sha256") {
                published.clone().into_bytes()
            } else {
                let file = |name| format!("https://registry.example/{name}");
                serde_json::json!({ "extensions": [{
                    "namespace": "pub", "name": "ext", "version": "1.0.0",
                    "files": { "download": file("x.vsix"), "sha256": file("x.sha256") },
                }] })
                .to_string()
                .into_bytes()
            })
        });
        let registry = of(&server);
        let mut details = registry.details("pub.ext", "1.0.0").unwrap();
        assert!(fetch(&registry, &details, &to, false, |_, _| Ok(hash.clone())).is_ok());
        let wrong = fetch(&registry, &details, &to, false, |_, _| Ok("00".into()));
        assert_eq!(wrong.unwrap_err().code, "ECHECKSUM");
        details.sha256 = None;
        let none = fetch(&registry, &details, &to, false, |_, _| {
            panic!("downloaded without asking")
        });
        assert_eq!(none.unwrap_err().code, "ENOCHECKSUM");
        assert!(fetch(&registry, &details, &to, true, |_, _| Ok("00".into())).is_ok());
    }

    /// Installs from the real registry. Run by hand, for it needs a network:
    /// `cargo test -- --ignored --nocapture from_open_vsx`
    #[test]
    #[ignore]
    fn from_open_vsx() {
        let dir = tempfile::tempdir().unwrap();
        let registry = Registry {
            address: registry::DEFAULT.into(),
            server: Network,
        };
        let found = registry
            .search("prettier", None, "relevance", 0, 5)
            .unwrap();
        println!("{:#?}", found.extensions.first());
        for id in [
            "esbenp.prettier-vscode",
            "charliermarsh.ruff",
            "redhat.java",
        ] {
            let versions = registry.versions(id, 0).unwrap();
            let version = versions.versions.iter().find(|v| !v.pre_release).unwrap();
            let details = registry.details(id, &version.version).unwrap();
            let file = Scratch::new(dir.path()).unwrap();
            fetch(&registry, &details, &file.0, false, |url, to| {
                download::file(url, to, MAX_DOWNLOAD, |_, _| {})
            })
            .unwrap();
            let folder =
                install::unpack(&file.0, dir.path(), Some((id, &version.version))).unwrap();
            println!("{folder} ({})", details.download);
        }
    }

    /// A picture of a real README, whose address leads to another server.
    /// `cargo test -- --ignored --nocapture a_picture_from_github`
    #[test]
    #[ignore]
    fn a_picture_from_github() {
        let url =
            "https://github.com/tonybaloney/vscode-pets/raw/main/docs/source/_static/winter.gif";
        let bytes = registry::picture(&Network, url).unwrap();
        println!("{} bytes", bytes.len());
        assert!(bytes.starts_with(b"GIF8"));
    }
}
