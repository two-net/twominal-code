//! The extension registry: any service with the API of Open VSX (SRS EXT-2).
//! Microsoft's Marketplace is refused (EXT-3): its terms allow only
//! Microsoft's own products to use it.
//!
//! Everything that comes in is read leniently. An entry that makes no sense
//! is left out, and what is missing stays empty.

use serde::Serialize;
use serde_json::Value;
use tauri::Url;

use crate::platform::download;
use crate::platform::error::{Error, Result};
use crate::platform::fs::safe_name;

pub const DEFAULT: &str = "https://open-vsx.org";
pub const SETTING: &str = "twominal.extensions.registry";

const MAX_ANSWER: u64 = 32 * 1024 * 1024;
/// READMEs, changelogs and icons.
const MAX_ASSET: u64 = 8 * 1024 * 1024;
/// Pictures in READMEs. Recordings of the screen are among them.
const MAX_PICTURE: u64 = 32 * 1024 * 1024;

/// Microsoft's Marketplace and the servers it sends its files from.
const REFUSED: [&str; 5] = [
    "visualstudio.com",
    "vsassets.io",
    "vscode-cdn.net",
    "vscode-unpkg.net",
    "gallerycdn.azure.cn",
];

/// The registry's address, from the user's setting.
pub fn address(setting: Option<&Value>) -> Result<String> {
    let given = setting
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or(DEFAULT);
    allowed(given)?;
    Ok(given.trim_end_matches('/').to_owned())
}

/// Whether something may be fetched from an address.
pub fn allowed(address: &str) -> Result<Url> {
    let url = Url::parse(address)
        .map_err(|_| Error::new("EINVAL", format!("{address} is not a web address")))?;
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    if REFUSED
        .iter()
        .any(|name| host == *name || host.ends_with(&format!(".{name}")))
    {
        return Err(Error::new(
            "EMARKETPLACE",
            format!("{host} belongs to Microsoft's Marketplace, whose terms allow only Microsoft's products to use it"),
        ));
    }
    let secure = url.scheme() == "https" || (url.scheme() == "http" && download::is_local(address));
    if !secure || host.is_empty() {
        return Err(Error::new(
            "EINVAL",
            format!("{address} is not an https address"),
        ));
    }
    Ok(url)
}

/// A picture that a README or a changelog shows. It may be anywhere on the
/// web, but not on this computer, whose servers are no author's business.
pub fn picture(server: &impl Server, url: &str) -> Result<Vec<u8>> {
    if allowed(url)?.scheme() != "https" || download::is_local(url) {
        return Err(Error::new(
            "EACCES",
            "pictures are only loaded from the web, over https",
        ));
    }
    server.get(url, MAX_PICTURE)
}

/// The name that the registry and VSIX files have for this computer.
pub fn platform() -> &'static str {
    let musl = cfg!(target_env = "musl");
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "darwin-arm64",
        ("macos", _) => "darwin-x64",
        ("windows", "aarch64") => "win32-arm64",
        ("windows", _) => "win32-x64",
        (_, "aarch64") if musl => "alpine-arm64",
        (_, _) if musl => "alpine-x64",
        (_, "aarch64") => "linux-arm64",
        (_, "arm") => "linux-armhf",
        _ => "linux-x64",
    }
}

pub const UNIVERSAL: &str = "universal";

/// `publisher.name`, as its two parts.
pub fn split_id(id: &str) -> Result<(&str, &str)> {
    id.split_once('.')
        .filter(|(publisher, name)| safe_name(publisher) && safe_name(name))
        .ok_or_else(|| Error::new("EINVAL", format!("{id} is not the id of an extension")))
}

/// An extension in a list.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub id: String,
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub description: String,
    pub downloads: u64,
    pub rating: Option<f64>,
    /// The registry knows that the publisher is who they say.
    pub verified: bool,
    pub deprecated: bool,
    pub icon: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Results {
    pub total: u64,
    pub extensions: Vec<Found>,
}

/// One version that this computer can run.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub version: String,
    /// `engines.vscode`.
    pub engine: String,
    pub pre_release: bool,
    pub date: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Versions {
    /// The newest first.
    pub versions: Vec<Version>,
    /// Where the next ones begin, if there are more.
    pub next: Option<u64>,
}

/// All about one version.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    #[serde(flatten)]
    pub found: Found,
    pub engine: String,
    pub pre_release: bool,
    pub date: String,
    pub categories: Vec<String>,
    pub license: Option<String>,
    pub homepage: Option<String>,
    pub repository: Option<String>,
    pub bugs: Option<String>,
    /// Extensions it cannot do without.
    pub dependencies: Vec<String>,
    /// Extensions that come with it.
    pub pack: Vec<String>,
    pub readme: Option<String>,
    pub changelog: Option<String>,
    /// The registry has a checksum of the file (SEC-5).
    pub checksum: bool,
    #[serde(skip)]
    pub download: String,
    #[serde(skip)]
    pub sha256: Option<String>,
}

fn text(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_owned()
}

fn some(value: &Value, key: &str) -> Option<String> {
    Some(text(value, key)).filter(|text| !text.is_empty())
}

fn found(entry: &Value) -> Option<Found> {
    let id = format!(
        "{}.{}",
        entry["namespace"].as_str()?,
        entry["name"].as_str()?
    );
    split_id(&id).ok()?;
    let version = entry["version"].as_str().filter(|v| safe_name(v))?;
    Some(Found {
        name: some(entry, "displayName").unwrap_or_else(|| text(entry, "name")),
        publisher: some(entry, "namespaceDisplayName").unwrap_or_else(|| text(entry, "namespace")),
        version: version.to_owned(),
        description: text(entry, "description"),
        downloads: entry["downloadCount"].as_u64().unwrap_or(0),
        rating: entry["averageRating"].as_f64(),
        verified: entry["verified"].as_bool().unwrap_or(false),
        deprecated: entry["deprecated"].as_bool().unwrap_or(false),
        icon: some(&entry["files"], "icon"),
        id,
    })
}

fn version(entry: &Value) -> Option<Version> {
    Some(Version {
        version: entry["version"]
            .as_str()
            .filter(|v| safe_name(v))?
            .to_owned(),
        engine: text(&entry["engines"], "vscode"),
        pre_release: entry["preRelease"].as_bool().unwrap_or(false),
        date: text(entry, "timestamp"),
    })
}

/// Dependencies come as `{ namespace, extension }`.
fn ids(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let id = format!(
                "{}.{}",
                entry["namespace"].as_str()?,
                entry["extension"].as_str()?
            );
            split_id(&id).ok()?;
            Some(id)
        })
        .collect()
}

fn details(entry: &Value) -> Option<Details> {
    let files = &entry["files"];
    let version = version(entry)?;
    Some(Details {
        found: found(entry)?,
        engine: version.engine,
        pre_release: version.pre_release,
        date: version.date,
        categories: entry["categories"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|c| c.as_str().map(str::to_owned))
            .collect(),
        license: some(entry, "license"),
        homepage: some(entry, "homepage"),
        repository: some(entry, "repository"),
        bugs: some(entry, "bugs"),
        dependencies: ids(&entry["dependencies"]),
        pack: ids(&entry["bundledExtensions"]),
        readme: some(files, "readme"),
        changelog: some(files, "changelog"),
        checksum: some(files, "sha256").is_some(),
        download: some(files, "download")?,
        sha256: some(files, "sha256"),
    })
}

/// How the registry is asked. The tests have a stand-in for the network.
pub trait Server {
    fn get(&self, url: &str, max: u64) -> Result<Vec<u8>>;
}

pub struct Network;

impl Server for Network {
    fn get(&self, url: &str, max: u64) -> Result<Vec<u8>> {
        allowed(url)?;
        download::bytes(url, max)
    }
}

pub struct Registry<S> {
    pub address: String,
    pub server: S,
}

impl<S: Server> Registry<S> {
    fn ask(&self, path: &str, query: &[(&str, &str)]) -> Result<Value> {
        let mut url = allowed(&format!("{}/api/-/{path}", self.address))?;
        url.query_pairs_mut().extend_pairs(query);
        let answer = self.server.get(url.as_str(), MAX_ANSWER)?;
        serde_json::from_slice(&answer).map_err(|_| {
            Error::new(
                "EINVAL",
                format!("{} does not answer like an Open VSX registry", self.address),
            )
        })
    }

    pub fn search(
        &self,
        query: &str,
        category: Option<&str>,
        sort: &str,
        offset: u64,
        size: u64,
    ) -> Result<Results> {
        let (offset, size) = (offset.to_string(), size.min(100).to_string());
        let mut ask = vec![
            ("query", query),
            ("sortBy", sort),
            ("sortOrder", "desc"),
            ("offset", &offset),
            ("size", &size),
        ];
        if let Some(category) = category {
            ask.push(("category", category));
        }
        let answer = self.ask("search", &ask)?;
        Ok(Results {
            total: answer["totalSize"].as_u64().unwrap_or(0),
            extensions: answer["extensions"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(found)
                .collect(),
        })
    }

    /// The versions for this computer. A build for its platform and one for
    /// every platform are listed apart, and an extension may have changed
    /// from one kind to the other, so both are asked for.
    pub fn versions(&self, id: &str, offset: u64) -> Result<Versions> {
        split_id(id)?;
        const SIZE: u64 = 25;
        let (from, size) = (offset.to_string(), SIZE.to_string());
        let mut versions: Vec<Version> = Vec::new();
        let mut more = false;
        for target in [platform(), UNIVERSAL] {
            let answer = self.ask(
                "query",
                &[
                    ("extensionId", id),
                    ("includeAllVersions", "true"),
                    ("targetPlatform", target),
                    ("offset", &from),
                    ("size", &size),
                ],
            )?;
            more |= answer["totalSize"].as_u64().unwrap_or(0) > offset + SIZE;
            for found in answer["extensions"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(version)
            {
                if !versions.iter().any(|v| v.version == found.version) {
                    versions.push(found);
                }
            }
        }
        // Timestamps in one format and time zone, so their order is that of time.
        versions.sort_by(|a, b| b.date.cmp(&a.date));
        Ok(Versions {
            versions,
            next: more.then_some(offset + SIZE),
        })
    }

    /// One version, in the build for this computer.
    pub fn details(&self, id: &str, version: &str) -> Result<Details> {
        split_id(id)?;
        for target in [platform(), UNIVERSAL] {
            let answer = self.ask(
                "query",
                &[
                    ("extensionId", id),
                    ("extensionVersion", version),
                    ("targetPlatform", target),
                ],
            )?;
            let found = answer["extensions"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(details)
                .find(|d| d.found.id.eq_ignore_ascii_case(id) && d.found.version == version);
            if let Some(found) = found {
                return Ok(found);
            }
        }
        Err(Error::new(
            "ENOENT",
            format!("the registry has no {id} {version} for this computer"),
        ))
    }

    /// A README, a changelog or an icon. Only files of the registry itself.
    pub fn asset(&self, url: &str) -> Result<Vec<u8>> {
        let own = allowed(&self.address)?;
        if allowed(url)?.origin() != own.origin() {
            return Err(Error::new(
                "EACCES",
                "this file does not belong to the registry",
            ));
        }
        self.server.get(url, MAX_ASSET)
    }

    /// The published SHA-256 of a version's file, if there is one.
    pub fn checksum(&self, details: &Details) -> Result<Option<String>> {
        let Some(url) = &details.sha256 else {
            return Ok(None);
        };
        let answer = String::from_utf8_lossy(&self.server.get(url, 4096)?).into_owned();
        // Alone, or with the file's name after it.
        let hash = answer.split_whitespace().next().unwrap_or_default();
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Error::new(
                "EINVAL",
                "the registry's checksum for this extension cannot be read",
            ));
        }
        Ok(Some(hash.to_owned()))
    }
}

#[cfg(test)]
pub mod testing {
    use super::*;
    use std::cell::RefCell;

    type Answer = Box<dyn Fn(&Url) -> Option<Vec<u8>>>;

    /// A registry without a network: a function from addresses to answers.
    pub struct Fake {
        pub asked: RefCell<Vec<String>>,
        pub answer: Answer,
    }

    impl Server for &Fake {
        fn get(&self, url: &str, _max: u64) -> Result<Vec<u8>> {
            self.asked.borrow_mut().push(url.to_owned());
            (self.answer)(&Url::parse(url).unwrap()).ok_or_else(|| Error::new("ENOENT", "none"))
        }
    }

    pub fn fake(answer: impl Fn(&Url) -> Option<Vec<u8>> + 'static) -> Fake {
        Fake {
            asked: RefCell::default(),
            answer: Box::new(answer),
        }
    }

    pub fn of(fake: &Fake) -> Registry<&Fake> {
        Registry {
            address: "https://registry.example".into(),
            server: fake,
        }
    }

    pub fn asks(url: &Url, key: &str) -> String {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::testing::*;
    use super::*;
    use serde_json::json;

    fn entry(version: &str, target: &str, pre: bool, date: &str) -> Value {
        json!({
            "namespace": "Pub", "name": "ext", "version": version, "targetPlatform": target,
            "preRelease": pre, "timestamp": date, "engines": { "vscode": "^1.90.0" },
            "dependencies": [{ "namespace": "a", "extension": "b" }, { "namespace": "../x", "extension": "b" }],
            "files": {
                "download": format!("https://registry.example/{version}@{target}.vsix"),
                "sha256": format!("https://registry.example/{version}@{target}.sha256"),
            },
        })
    }

    #[test]
    fn the_address_comes_from_the_setting() {
        let address = |text: &str| address(Some(&json!(text)));
        assert_eq!(super::address(None).unwrap(), DEFAULT);
        assert_eq!(address("").unwrap(), DEFAULT);
        assert_eq!(address("https://a.com/x/").unwrap(), "https://a.com/x");
        assert!(address("http://localhost:8080").is_ok());
        for bad in ["http://a.com", "file:///etc", "a.com", "https://"] {
            assert_eq!(address(bad).unwrap_err().code, "EINVAL", "{bad}");
        }
    }

    // EXT-3
    #[test]
    fn microsofts_marketplace_is_refused() {
        for bad in [
            "https://marketplace.visualstudio.com/_apis/public/gallery",
            "https://Marketplace.VisualStudio.com",
            "https://x.gallery.vsassets.io",
            "https://www.vscode-unpkg.net/_gallery",
        ] {
            assert_eq!(
                address(Some(&json!(bad))).unwrap_err().code,
                "EMARKETPLACE",
                "{bad}"
            );
            // Nor may another registry send us there.
            assert_eq!(Network.get(bad, 1).unwrap_err().code, "EMARKETPLACE");
        }
        assert!(address(Some(&json!("https://notvisualstudio.com"))).is_ok());
    }

    #[test]
    fn searches_and_leaves_out_what_makes_no_sense() {
        let server = fake(|url| {
            assert_eq!(url.path(), "/api/-/search");
            assert_eq!(asks(url, "query"), "a & b");
            Some(
                json!({ "totalSize": 7, "extensions": [
                    { "namespace": "p", "name": "n", "version": "1.0.0", "displayName": "N", "downloadCount": 5, "verified": true },
                    { "namespace": "p", "name": "../n", "version": "1.0.0" },
                    { "namespace": "p", "name": "n" },
                    3,
                ] })
                .to_string()
                .into_bytes(),
            )
        });
        let found = of(&server)
            .search("a & b", None, "relevance", 0, 20)
            .unwrap();
        assert_eq!(found.total, 7);
        assert_eq!(found.extensions.len(), 1);
        let first = &found.extensions[0];
        assert_eq!((first.id.as_str(), first.name.as_str()), ("p.n", "N"));
        assert_eq!((first.downloads, first.verified), (5, true));
    }

    #[test]
    fn lists_builds_for_this_computer_and_for_all() {
        let server = fake(|url| {
            let entries = if asks(url, "targetPlatform") == UNIVERSAL {
                vec![
                    entry("1.0.0", UNIVERSAL, false, "2026-01-01T00:00:00Z"),
                    entry("2.0.0", UNIVERSAL, false, "2026-02-02T00:00:00Z"),
                ]
            } else {
                vec![
                    entry("3.0.0", platform(), true, "2026-03-01T00:00:00Z"),
                    entry("2.0.0", platform(), false, "2026-02-01T00:00:00Z"),
                ]
            };
            Some(
                json!({ "totalSize": 26, "extensions": entries })
                    .to_string()
                    .into_bytes(),
            )
        });
        let found = of(&server).versions("pub.ext", 0).unwrap();
        let names: Vec<_> = found
            .versions
            .iter()
            .map(|v| (v.version.as_str(), v.pre_release))
            .collect();
        assert_eq!(names, [("3.0.0", true), ("2.0.0", false), ("1.0.0", false)]);
        assert_eq!(found.versions[0].engine, "^1.90.0");
        assert_eq!(found.next, Some(25));
        assert_eq!(of(&server).versions("../x", 0).unwrap_err().code, "EINVAL");
    }

    #[test]
    fn takes_the_build_for_this_computer_first() {
        let answer = |for_platform: bool| {
            move |url: &Url| {
                let target = asks(url, "targetPlatform");
                let found = (target == UNIVERSAL || for_platform)
                    .then(|| entry("2.0.0", &target, false, ""));
                Some(
                    json!({ "extensions": found.into_iter().collect::<Vec<_>>() })
                        .to_string()
                        .into_bytes(),
                )
            }
        };
        let download = |for_platform| {
            let server = fake(answer(for_platform));
            of(&server).details("PUB.ext", "2.0.0").unwrap()
        };
        assert!(download(true).download.contains(platform()));
        assert!(download(false).download.contains(UNIVERSAL));
        assert_eq!(download(false).dependencies, ["a.b"]);
        let server = fake(answer(false));
        assert_eq!(
            of(&server).details("pub.ext", "9.0.0").unwrap_err().code,
            "ENOENT"
        );
    }

    #[test]
    fn reads_checksums_and_only_its_own_files() {
        let hash = "ab".repeat(32);
        let body = format!("{hash}  pub.ext.vsix\n");
        let server = fake(move |url| url.path().ends_with(".sha256").then(|| body.clone().into()));
        let mut one = details(&entry("1.0.0", UNIVERSAL, false, "")).unwrap();
        assert_eq!(of(&server).checksum(&one).unwrap(), Some(hash));
        one.sha256 = None;
        assert_eq!(of(&server).checksum(&one).unwrap(), None);
        let bad = fake(|_| Some(b"<html>".to_vec()));
        one.sha256 = Some("https://registry.example/x".into());
        assert_eq!(of(&bad).checksum(&one).unwrap_err().code, "EINVAL");
        assert_eq!(
            of(&bad).asset("https://other.example/x").unwrap_err().code,
            "EACCES"
        );
        assert!(of(&bad).asset("https://registry.example/icon.png").is_ok());
    }

    #[test]
    fn pictures_come_from_the_web_only() {
        let server = fake(|_| Some(b"GIF89a".to_vec()));
        assert_eq!(
            picture(&&server, "https://pictures.example/a.gif").unwrap(),
            b"GIF89a"
        );
        for bad in [
            "http://pictures.example/a.gif",
            "http://localhost:8080/a.gif",
            "https://127.0.0.1/a.gif",
            "https://x.gallerycdn.vsassets.io/a.gif",
            "file:///etc/passwd",
            "a.gif",
        ] {
            assert!(picture(&&server, bad).is_err(), "{bad}");
        }
        assert_eq!(server.asked.borrow().len(), 1);
    }
}
