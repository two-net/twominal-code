//! The public ACP Registry (SRS ACP-6): which agents there are, and how each
//! is installed on this computer. The last copy is kept in
//! `<data>/agents/registry.json`, as the registry wrote it, for when there is
//! no network.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::platform::download;
use crate::platform::error::{Error, Result};
use crate::platform::fs::atomic_write;

pub const URL: &str = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
/// A copy younger than this is used without asking again.
const FRESH: Duration = Duration::from_secs(24 * 60 * 60);
const MAX_SIZE: u64 = 16 * 1024 * 1024;

/// How an agent gets onto this computer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Source {
    /// An archive, or a bare program, for this platform.
    #[serde(rename_all = "camelCase")]
    Binary {
        archive: String,
        cmd: String,
        sha256: Option<String>,
    },
    /// An npm package. Needs Node.js.
    Npm { package: String },
    /// A Python package. Needs uv.
    Uv { package: String },
}

/// One entry of the registry, as far as this app uses it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryAgent {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub website: Option<String>,
    pub repository: Option<String>,
    pub authors: Vec<String>,
    pub license: Option<String>,
    /// How to install it here; none if it has nothing for this platform.
    pub source: Option<Source>,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
}

/// The registry's names for this platform, best first.
fn platforms() -> Vec<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        other => other,
    };
    let plain = format!("{os}-{}", std::env::consts::ARCH);
    if cfg!(target_env = "musl") {
        vec![format!("{plain}-musl"), plain]
    } else {
        vec![plain]
    }
}

/// A name and one exact version. Package managers take much more: addresses,
/// Git repositories, tags, ranges, options. For those no checksum is
/// published, or they are another package tomorrow (SEC-5).
static NPM_PACKAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(@[a-zA-Z0-9~][a-zA-Z0-9._~-]*/)?[a-zA-Z0-9~][a-zA-Z0-9._~-]*@[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$",
    )
    .expect("a valid pattern")
});
static PYTHON_PACKAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[a-zA-Z0-9][a-zA-Z0-9._-]*(\[[a-zA-Z0-9._,-]+\])?(==|@)[0-9][0-9a-zA-Z.+!-]*$")
        .expect("a valid pattern")
});

/// Reads the entries. One this app cannot read is left out, not an error:
/// the registry may grow kinds that did not exist when this was written.
pub fn parse(text: &str) -> Result<Vec<RegistryAgent>> {
    let root: Value = serde_json::from_str(text).map_err(|e| {
        Error::new(
            "EINVAL",
            format!("the agent registry is not valid JSON: {e}"),
        )
    })?;
    let agents = root["agents"]
        .as_array()
        .ok_or_else(|| Error::new("EINVAL", "the agent registry has no list of agents"))?;
    Ok(agents
        .iter()
        .filter_map(|entry| entry_of(entry, &platforms()))
        .collect())
}

fn entry_of(entry: &Value, platforms: &[String]) -> Option<RegistryAgent> {
    let text = |key: &str| entry[key].as_str().map(str::to_owned);
    let id = text("id").filter(|id| super::safe_name(id))?;
    let version = text("version").filter(|v| super::safe_name(v))?;
    let distribution = &entry["distribution"];
    let binary = platforms
        .iter()
        .map(|p| &distribution["binary"][p.as_str()])
        .find_map(|target| {
            let source = Source::Binary {
                archive: target["archive"]
                    .as_str()
                    .filter(|url| url.starts_with("https://"))?
                    .to_owned(),
                cmd: target["cmd"].as_str()?.to_owned(),
                sha256: target["sha256"].as_str().map(str::to_lowercase),
            };
            Some((source, target))
        });
    let package = |kind: &str, pattern: &Regex| {
        let target = &distribution[kind];
        let package = target["package"].as_str().filter(|p| pattern.is_match(p))?;
        Some((package.to_owned(), target))
    };
    let found = binary
        .or_else(|| package("npx", &NPM_PACKAGE).map(|(package, t)| (Source::Npm { package }, t)))
        .or_else(|| {
            package("uvx", &PYTHON_PACKAGE).map(|(package, t)| (Source::Uv { package }, t))
        });
    let (source, target) = match found {
        Some((source, target)) => (Some(source), target),
        None => (None, &Value::Null),
    };
    Some(RegistryAgent {
        name: text("name").unwrap_or_else(|| id.clone()),
        id,
        version,
        description: text("description").unwrap_or_default(),
        website: text("website").filter(|url| url.starts_with("https://")),
        repository: text("repository").filter(|url| url.starts_with("https://")),
        authors: strings(&entry["authors"]),
        license: text("license"),
        source,
        args: strings(&target["args"]),
        env: target["env"]
            .as_object()
            .map(|env| {
                env.iter()
                    .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
                    .collect()
            })
            .unwrap_or_default(),
    })
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

/// The registry as the Agents page shows it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Registry {
    pub agents: Vec<RegistryAgent>,
    /// When this copy was fetched, in milliseconds since the epoch.
    pub fetched_at: Option<f64>,
    /// Why it could not be fetched now, if it could not.
    pub error: Option<String>,
}

/// The kept copy and its age.
fn kept(file: &Path) -> Option<(Vec<RegistryAgent>, SystemTime)> {
    let agents = parse(&std::fs::read_to_string(file).ok()?).ok()?;
    Some((agents, file.metadata().ok()?.modified().ok()?))
}

/// The entry to install, from the kept copy.
pub fn entry(dir: &Path, id: &str) -> Option<RegistryAgent> {
    let (agents, _) = kept(&dir.join("registry.json"))?;
    agents.into_iter().find(|a| a.id == id)
}

/// The kept copy while it is fresh, or else a new one. Without a network the
/// kept copy serves, whatever its age, with the reason.
pub fn load(dir: &Path, refresh: bool, fetch: impl Fn() -> Result<String>) -> Registry {
    let file = dir.join("registry.json");
    let kept = kept(&file);
    let fresh = kept
        .as_ref()
        .is_some_and(|(_, at)| at.elapsed().is_ok_and(|age| age < FRESH));
    let millis = |at: SystemTime| {
        at.duration_since(UNIX_EPOCH)
            .ok()
            .map(|d| d.as_secs_f64() * 1000.0)
    };
    let error = if fresh && !refresh {
        None
    } else {
        match fetch().and_then(|text| Ok((parse(&text)?, text))) {
            Ok((agents, text)) => {
                if let Err(err) = atomic_write(&file, text.as_bytes()) {
                    log::warn!("cannot keep the agent registry: {err}");
                }
                return Registry {
                    agents,
                    fetched_at: millis(SystemTime::now()),
                    error: None,
                };
            }
            Err(err) => Some(err.message),
        }
    };
    let (agents, at) = match kept {
        Some((agents, at)) => (agents, millis(at)),
        None => (Vec::new(), None),
    };
    Registry {
        agents,
        fetched_at: at,
        error,
    }
}

pub fn fetch() -> Result<String> {
    download::text(URL, MAX_SIZE)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn here() -> String {
        platforms().pop().unwrap()
    }

    fn sample() -> String {
        serde_json::json!({
            "version": "9",
            "agents": [
                {
                    "id": "one", "name": "One", "version": "1.2.3", "description": "First",
                    "authors": ["A"], "license": "MIT", "website": "http://insecure.example",
                    "distribution": {
                        "binary": { here(): {
                            "archive": "https://example.com/one.zip", "cmd": "./one",
                            "args": ["acp"], "env": { "A": "1", "B": 2 }, "sha256": "ABCD"
                        } },
                        "npx": { "package": "one@1.2.3" }
                    }
                },
                { "id": "two", "version": "2", "distribution": {
                    "npx": { "package": "@scope/two@2.0.0", "args": ["--acp"] } } },
                { "id": "three", "version": "3", "distribution": { "uvx": { "package": "three==3" } } },
                { "id": "elsewhere", "version": "1", "distribution": {
                    "binary": { "plan9-mips": { "archive": "https://example.com/x", "cmd": "x" } } } },
                { "id": "../evil", "version": "1", "distribution": { "npx": { "package": "x" } } },
                { "id": "option", "version": "1", "distribution": { "npx": { "package": "--global" } } },
                { "id": "plain-http", "version": "1", "distribution": {
                    "binary": { here(): { "archive": "http://example.com/x", "cmd": "x" } } } },
                "nonsense"
            ],
            "extensions": []
        })
        .to_string()
    }

    // ACP-6
    #[test]
    fn reads_what_it_knows_and_leaves_out_the_rest() {
        let agents = parse(&sample()).unwrap();
        let ids: Vec<_> = agents.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(
            ids,
            ["one", "two", "three", "elsewhere", "option", "plain-http"]
        );
        // This platform's program comes before a package.
        assert_eq!(
            agents[0].source,
            Some(Source::Binary {
                archive: "https://example.com/one.zip".into(),
                cmd: "./one".into(),
                sha256: Some("abcd".into())
            })
        );
        assert_eq!(agents[0].args, ["acp"]);
        assert_eq!(agents[0].env, BTreeMap::from([("A".into(), "1".into())]));
        assert_eq!(agents[0].website, None);
        assert_eq!(
            agents[1].source,
            Some(Source::Npm {
                package: "@scope/two@2.0.0".into()
            })
        );
        assert_eq!(agents[1].name, "two");
        assert_eq!(
            agents[2].source,
            Some(Source::Uv {
                package: "three==3".into()
            })
        );
        assert!(agents[3..].iter().all(|a| a.source.is_none()));
        assert!(parse("{}").is_err());
        assert!(parse("<html>").is_err());
    }

    #[test]
    fn a_package_is_a_name_and_one_version() {
        for good in [
            "one@1.2.3",
            "@scope/one.two@10.0.0-beta.1",
            "one@1.0.0+build.5",
        ] {
            assert!(NPM_PACKAGE.is_match(good), "{good}");
        }
        for bad in [
            "one",
            "one@latest",
            "one@^1.2.3",
            "one@1",
            "one@1.x",
            "one@npm:other@1.2.3",
            "one@https://example.com/one.tgz",
            "https://example.com/one-1.2.3.tgz",
            "git+ssh://git@example.com/one.git#1.2.3",
            "someone/one@1.2.3",
            "github:someone/one",
            "file:../one@1.2.3",
            "../one@1.2.3",
            "--global@1.2.3",
            "one@1.2.3 two@1.2.3",
            "one@1.2.3\n",
            "",
        ] {
            assert!(!NPM_PACKAGE.is_match(bad), "{bad}");
        }
        for good in ["one==0.1", "one@0.1.44", "one_two[acp]==1.0rc1"] {
            assert!(PYTHON_PACKAGE.is_match(good), "{good}");
        }
        for bad in [
            "one",
            "one>=1",
            "one==1.*",
            "one==1,<2",
            "one@latest",
            "one @ https://example.com/one.whl",
            "one@https://example.com/one.whl",
            "git+https://example.com/one@1.0",
            "--python==3",
            "./one==1",
        ] {
            assert!(!PYTHON_PACKAGE.is_match(bad), "{bad}");
        }
    }

    #[test]
    fn the_kept_copy_serves_without_a_network() {
        let dir = tempfile::tempdir().unwrap();
        let offline = || Err(Error::new("ENET", "no network"));
        let first = load(dir.path(), false, offline);
        assert!(first.agents.is_empty());
        assert_eq!(first.error.as_deref(), Some("no network"));

        assert_eq!(load(dir.path(), false, || Ok(sample())).agents.len(), 6);
        // Fresh: no one is asked.
        let again = load(dir.path(), false, || panic!("asked the network"));
        assert_eq!(again.agents.len(), 6);
        assert!(again.error.is_none() && again.fetched_at.is_some());
        // Asked for, but offline, or given something else than the registry.
        let stale = load(dir.path(), true, offline);
        assert_eq!(stale.agents.len(), 6);
        assert!(stale.error.is_some());
        assert_eq!(
            load(dir.path(), true, || Ok("<html>".into())).agents.len(),
            6
        );
        assert!(entry(dir.path(), "two").is_some());
        assert!(entry(dir.path(), "nope").is_none());
    }
}
