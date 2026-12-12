//! Agents installed from the public ACP Registry (SRS ACP-6, SEC-5).
//!
//! - `<data>/agents/registry.json`: the last copy of the registry.
//! - `<data>/agents/installed.json`: which agents are installed, which
//!   version, and how each is started.
//! - `<data>/agents/<id>/<version>/`: the files of one version.
//!
//! An update installs next to the old version and then switches
//! `installed.json`, so a failed one changes nothing and a running agent
//! keeps its files. Folders that `installed.json` does not name are cleared
//! away once nothing runs from them.
//!
//! The webview names an agent by its id only. What is downloaded and run
//! comes from the registry, read here.

mod download;
mod install;
mod registry;

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::agent_process::AgentProcesses;
use super::env;
use super::error::{Error, Result};
use super::fs::{atomic_write, blocking};
use super::paths::AppPaths;
pub use registry::{Registry, Source};

/// Tells every window that the installed agents changed.
const CHANGED_EVENT: &str = "agents-changed";

/// Keeps an id or a version from the registry to one path segment.
fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '+'))
}

/// What runs the program of an installed agent.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Runtime_ {
    Node,
}

/// One agent in `installed.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    pub name: String,
    pub version: String,
    pub source: Source,
    /// The program, relative to the version's folder.
    pub program: String,
    /// What runs it, when it is a script.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime: Option<Runtime_>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Manifest {
    #[serde(default)]
    agents: BTreeMap<String, Installed>,
}

/// How to start an installed agent.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
}

/// An installed agent, as the webview sees it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAgent {
    pub id: String,
    pub name: String,
    pub version: String,
    pub source: Source,
    /// None if its files are gone or Node.js is.
    pub launch: Option<Launch>,
    /// Why it cannot be started: `files` or `node` is missing.
    pub missing: Option<&'static str>,
}

/// What an installation reports while it runs.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Progress {
    Download { received: u64, total: Option<u64> },
    Unpack,
    Log { text: String },
}

#[derive(Default)]
pub struct Agents {
    /// Held while `installed.json` is read and written.
    manifest: Mutex<()>,
    /// The agents being installed or removed.
    busy: Mutex<HashSet<String>>,
}

/// Marks an agent as busy for as long as it lives.
struct Busy<'a>(&'a Agents, String);

impl Agents {
    fn busy(&self, id: &str) -> Result<Busy<'_>> {
        let mut busy = self.busy.lock().unwrap_or_else(|e| e.into_inner());
        if !busy.insert(id.to_owned()) {
            return Err(Error::new(
                "EBUSY",
                "this agent is already being installed or removed",
            ));
        }
        Ok(Busy(self, id.to_owned()))
    }

    fn change(&self, dir: &Path, change: impl FnOnce(&mut Manifest)) -> Result<()> {
        let _held = self.manifest.lock().unwrap_or_else(|e| e.into_inner());
        let mut manifest = read_manifest(dir)?;
        change(&mut manifest);
        let text = serde_json::to_vec_pretty(&manifest)
            .map_err(|e| Error::new("EINVAL", e.to_string()))?;
        atomic_write(&dir.join("installed.json"), &text)
    }
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        let mut busy = self.0.busy.lock().unwrap_or_else(|e| e.into_inner());
        busy.remove(&self.1);
    }
}

/// A file that is missing lists nothing; one that cannot be read is an
/// error, so that writing it anew does not lose what it says.
fn read_manifest(dir: &Path) -> Result<Manifest> {
    let file = dir.join("installed.json");
    match std::fs::read(&file) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| Error::new("EINVAL", format!("cannot read {}: {e}", file.display()))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Manifest::default()),
        Err(e) => Err(e.into()),
    }
}

fn launch_of(dir: &Path, id: &str, agent: &Installed) -> std::result::Result<Launch, &'static str> {
    let program = dir.join(id).join(&agent.version).join(&agent.program);
    if !program.is_file() {
        return Err("files");
    }
    let program = program.to_string_lossy().into_owned();
    let (command, mut args) = match agent.runtime {
        None => (program, Vec::new()),
        Some(Runtime_::Node) => {
            let node = env::which("node").ok_or("node")?;
            (node.to_string_lossy().into_owned(), vec![program])
        }
    };
    args.extend(agent.args.iter().cloned());
    Ok(Launch {
        command,
        args,
        env: agent.env.clone(),
    })
}

fn list(dir: &Path) -> Result<Vec<InstalledAgent>> {
    Ok(read_manifest(dir)?
        .agents
        .into_iter()
        .filter(|(id, agent)| safe_name(id) && safe_name(&agent.version))
        .map(|(id, agent)| {
            let launch = launch_of(dir, &id, &agent);
            InstalledAgent {
                missing: launch.as_ref().err().copied(),
                launch: launch.ok(),
                id,
                name: agent.name,
                version: agent.version,
                source: agent.source,
            }
        })
        .collect())
}

/// Clears away versions that are neither installed, being installed, nor running.
fn sweep(dir: &Path, agents: &Agents, in_use: impl Fn(&Path) -> bool) {
    let _held = agents.manifest.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(manifest) = read_manifest(dir) else {
        return;
    };
    let folders = |dir: &Path| -> Vec<PathBuf> {
        std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                    .map(|e| e.path())
                    .collect()
            })
            .unwrap_or_default()
    };
    let name = |path: &Path| path.file_name().map(|n| n.to_string_lossy().into_owned());
    for agent in folders(dir) {
        let Some(id) = name(&agent) else { continue };
        if agents
            .busy
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(&id)
        {
            continue;
        }
        let current = manifest.agents.get(&id).map(|a| a.version.clone());
        for version in folders(&agent) {
            if name(&version) != current && !in_use(&version) {
                if let Err(err) = std::fs::remove_dir_all(&version) {
                    log::warn!("cannot remove {}: {err}", version.display());
                }
            }
        }
        // Only goes if it is empty.
        let _ = std::fs::remove_dir(&agent);
    }
}

fn folder<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.state::<AppPaths>().data_dir.join("agents")
}

/// Clears away what nothing needs any more: after a change, after an agent has
/// ended, and at the start, for agents that still ran when the app quit.
pub fn clear_unused<R: Runtime>(app: &AppHandle<R>) {
    let processes = app.state::<AgentProcesses>();
    sweep(&folder(app), &app.state::<Agents>(), |path| {
        processes.uses(path)
    });
}

fn changed<R: Runtime>(app: &AppHandle<R>) {
    clear_unused(app);
    let _ = app.emit(CHANGED_EVENT, ());
}

/// The registry: the kept copy while it is at most a day old, unless
/// `refresh`. This is the only place that contacts it.
#[tauri::command]
pub async fn agents_registry<R: Runtime>(app: AppHandle<R>, refresh: bool) -> Result<Registry> {
    blocking(move || Ok(registry::load(&folder(&app), refresh, registry::fetch))).await
}

#[tauri::command]
pub async fn agents_installed<R: Runtime>(app: AppHandle<R>) -> Result<Vec<InstalledAgent>> {
    blocking(move || {
        let found = list(&folder(&app));
        // The first to call this is a window that starts.
        std::thread::spawn(move || clear_unused(&app));
        found
    })
    .await
}

/// Installs the registry's version of an agent, or updates to it. Without a
/// checksum in the registry the download cannot be checked, and
/// `allow_unverified` must say that the user was told.
#[tauri::command]
pub async fn agents_install<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    allow_unverified: bool,
    progress: Channel<Progress>,
) -> Result<()> {
    blocking(move || {
        let dir = folder(&app);
        let agents = app.state::<Agents>();
        {
            let _busy = agents.busy(&id)?;
            let entry = registry::entry(&dir, &id)
                .ok_or_else(|| Error::new("ENOENT", format!("{id} is not in the registry")))?;
            let processes = app.state::<AgentProcesses>();
            let installed = install::install(
                &dir,
                &entry,
                allow_unverified,
                &|path| processes.uses(path),
                &|event| {
                    let _ = progress.send(event);
                },
            )?;
            agents.change(&dir, |manifest| {
                manifest.agents.insert(id.clone(), installed);
            })?;
        }
        log::info!("installed agent {id}");
        changed(&app);
        Ok(())
    })
    .await
}

/// Removes an agent. Sessions that run keep their files until they end.
#[tauri::command]
pub async fn agents_remove<R: Runtime>(app: AppHandle<R>, id: String) -> Result<()> {
    blocking(move || {
        let agents = app.state::<Agents>();
        {
            let _busy = agents.busy(&id)?;
            agents.change(&folder(&app), |manifest| {
                manifest.agents.remove(&id);
            })?;
        }
        log::info!("removed agent {id}");
        changed(&app);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed(version: &str) -> Installed {
        Installed {
            name: "One".into(),
            version: version.into(),
            source: Source::Npm {
                package: "one".into(),
            },
            program: "bin/one".into(),
            runtime: None,
            args: vec!["acp".into()],
            env: BTreeMap::new(),
        }
    }

    fn put(dir: &Path, id: &str, version: &str) -> PathBuf {
        let folder = dir.join(id).join(version);
        std::fs::create_dir_all(folder.join("bin")).unwrap();
        std::fs::write(folder.join("bin/one"), "x").unwrap();
        folder
    }

    #[test]
    fn names_stay_one_path_segment() {
        for name in ["claude-acp", "1.0.73+180523.e6179a031de9", "a_b"] {
            assert!(safe_name(name), "{name}");
        }
        for name in ["", ".", "..", "../x", "a/b", "a\\b", ".hidden", "a b"] {
            assert!(!safe_name(name), "{name}");
        }
    }

    #[test]
    fn the_manifest_says_what_is_installed_and_how_it_starts() {
        let dir = tempfile::tempdir().unwrap();
        let agents = Agents::default();
        assert!(list(dir.path()).unwrap().is_empty());
        let folder = put(dir.path(), "one", "1.0.0");
        agents
            .change(dir.path(), |m| {
                m.agents.insert("one".into(), installed("1.0.0"));
                m.agents.insert("gone".into(), installed("2.0.0"));
            })
            .unwrap();
        let found = list(dir.path()).unwrap();
        assert_eq!(found[0].missing, Some("files"));
        assert_eq!(
            found[1].launch,
            Some(Launch {
                command: folder.join("bin/one").to_string_lossy().into_owned(),
                args: vec!["acp".into()],
                env: BTreeMap::new()
            })
        );
        // A damaged file is not replaced by an empty one.
        std::fs::write(dir.path().join("installed.json"), "{ oops").unwrap();
        assert!(agents.change(dir.path(), |_| {}).is_err());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("installed.json")).unwrap(),
            "{ oops"
        );
    }

    #[test]
    fn old_versions_go_once_nothing_runs_from_them() {
        let dir = tempfile::tempdir().unwrap();
        let agents = Agents::default();
        let old = put(dir.path(), "one", "1.0.0");
        let new = put(dir.path(), "one", "2.0.0");
        let removed = put(dir.path(), "two", "1.0.0");
        let installing = put(dir.path(), "three", "1.0.0");
        agents
            .change(dir.path(), |m| {
                m.agents.insert("one".into(), installed("2.0.0"));
            })
            .unwrap();
        let busy = agents.busy("three").unwrap();
        assert_eq!(agents.busy("three").err().unwrap().code, "EBUSY");
        sweep(dir.path(), &agents, |path| path == old);
        assert!(old.exists() && new.exists() && installing.exists());
        assert!(!removed.exists() && !dir.path().join("two").exists());
        drop(busy);
        sweep(dir.path(), &agents, |_| false);
        assert!(!old.exists() && new.exists() && !installing.exists());
    }
}
