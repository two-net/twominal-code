//! Puts an extension into its folder, from a VSIX file: a zip archive with
//! the extension in `extension/`. The folder is complete before
//! `installed.json` names it.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;
use serde_json::Value;

use super::registry::{self, split_id};
use crate::platform::archive::{self, MAX_UNPACKED};
use crate::platform::error::{Error, Result};
use crate::platform::fs::{move_to, safe_name};
use crate::platform::l10n;

/// Unpacking and downloading happen under names that begin with this.
pub const UNFINISHED: &str = ".new-";
const MAX_MANIFEST: u64 = 32 * 1024 * 1024;

/// A file or a folder that goes away again, whatever happens.
pub struct Scratch(pub PathBuf);

impl Scratch {
    pub fn new(dir: &Path) -> Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        std::fs::create_dir_all(dir)?;
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        Ok(Self(
            dir.join(format!("{UNFINISHED}{}-{n}", std::process::id())),
        ))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0).or_else(|_| std::fs::remove_dir_all(&self.0));
    }
}

/// `package.json`, and `package.nls.json` with the texts it refers to, in the
/// user's language as far as the extension has them.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub manifest: Value,
    pub nls: Option<Value>,
    /// What a VSIX is made for, such as "win32-x64", if that is not this computer.
    pub other_platform: Option<String>,
}

fn json(bytes: &[u8]) -> Result<Value> {
    // Some are saved with a byte order mark.
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    serde_json::from_slice(bytes)
        .map_err(|e| Error::new("EINVAL", format!("its package.json cannot be read: {e}")))
}

/// The texts of a manifest. `read` gives a file of the extension, if it is there.
fn texts(language: &str, read: impl Fn(&str) -> Option<Vec<u8>>) -> Option<Value> {
    let file = |name: &str| read(name).and_then(|bytes| json(&bytes).ok());
    let mut texts = file("package.nls.json")?;
    let translated = file(&format!("package.nls.{language}.json"));
    if let (Some(all), Some(Value::Object(own))) = (texts.as_object_mut(), translated) {
        all.extend(own);
    }
    Some(texts)
}

/// The manifest of an extension's folder.
pub fn read_folder(folder: &Path) -> Result<Manifest> {
    Ok(Manifest {
        manifest: json(&std::fs::read(folder.join("package.json"))?)?,
        nls: texts(&l10n::language().tag, |name| {
            std::fs::read(folder.join(name)).ok()
        }),
        other_platform: None,
    })
}

/// The manifest inside a VSIX file.
pub fn read_vsix(file: &Path) -> Result<Manifest> {
    let entry = |name: &str| archive::read_entry(file, name, MAX_MANIFEST);
    let manifest = entry("extension/package.json")?.ok_or_else(|| {
        Error::new(
            "EINVAL",
            "this is not a VSIX file: it has no extension/package.json",
        )
    })?;
    Ok(Manifest {
        manifest: json(&manifest)?,
        nls: texts(&l10n::language().tag, |name| {
            entry(&format!("extension/{name}")).ok().flatten()
        }),
        other_platform: entry("extension.vsixmanifest")?
            .and_then(|bytes| target_platform(&String::from_utf8_lossy(&bytes)))
            .filter(|target| target != registry::platform() && target != registry::UNIVERSAL),
    })
}

/// The platform in the manifest around an extension, if it names one.
fn target_platform(manifest: &str) -> Option<String> {
    static TARGET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"<Identity\b[^>]*\bTargetPlatform\s*=\s*["']([^"']+)["']"#)
            .expect("the pattern is right")
    });
    Some(TARGET.captures(manifest)?[1].to_owned())
}

/// The id and the version a manifest gives its extension.
pub fn identity(manifest: &Value) -> Result<(String, String)> {
    let field = |key: &str| {
        manifest[key]
            .as_str()
            .filter(|text| safe_name(text))
            .ok_or_else(|| Error::new("EINVAL", format!("its package.json has no usable {key}")))
    };
    let id = format!("{}.{}", field("publisher")?, field("name")?);
    split_id(&id)?;
    Ok((id, field("version")?.to_owned()))
}

/// Unpacks a VSIX into a folder of its own below `dir`, and gives the
/// folder's name. With `expect`, it has to be that extension and version.
pub fn unpack(vsix: &Path, dir: &Path, expect: Option<(&str, &str)>) -> Result<String> {
    let (id, version) = identity(&read_vsix(vsix)?.manifest)?;
    if let Some((wanted, wanted_version)) = expect {
        if !id.eq_ignore_ascii_case(wanted) || version != wanted_version {
            return Err(Error::new(
                "EINVAL",
                format!("the registry sent {id} {version} for {wanted} {wanted_version}"),
            ));
        }
    }
    let scratch = Scratch::new(dir)?;
    archive::unzip_folder(vsix, "extension", &scratch.0, MAX_UNPACKED)?;
    let base = format!("{}-{version}", id.to_ascii_lowercase());
    // The same version again goes beside the first: a window may run that.
    let folder = (0..)
        .map(|n| match n {
            0 => base.clone(),
            n => format!("{base}-{n}"),
        })
        .find(|name| !dir.join(name).exists())
        .unwrap_or(base);
    move_to(&scratch.0, &dir.join(&folder))?;
    Ok(folder)
}

#[cfg(test)]
pub mod testing {
    use crate::platform::archive::testing::zip_of;

    pub fn vsix(id: &str, version: &str) -> Vec<u8> {
        let (publisher, name) = id.split_once('.').unwrap();
        let manifest = serde_json::json!({
            "publisher": publisher, "name": name, "version": version, "displayName": "%name%",
        });
        zip_of(&[
            ("extension.vsixmanifest", "<xml/>", None),
            (
                "extension/package.json",
                &format!("\u{feff}{manifest}"),
                None,
            ),
            ("extension/package.nls.json", r#"{"name":"Name"}"#, None),
            ("extension/out/main.js", "x", None),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::testing::vsix;
    use super::*;

    fn put(dir: &Path, bytes: &[u8]) -> PathBuf {
        let file = dir.join("file.vsix");
        std::fs::write(&file, bytes).unwrap();
        file
    }

    #[test]
    fn texts_are_in_the_language_as_far_as_there_are_any() {
        let read = |name: &str| match name {
            "package.nls.json" => Some(br#"{"name":"Name","more":"More"}"#.to_vec()),
            "package.nls.de.json" => Some("\u{feff}{\"name\":\"Der Name\"}".into()),
            "package.nls.fr.json" => Some(b"not json".to_vec()),
            _ => None,
        };
        let english = serde_json::json!({ "name": "Name", "more": "More" });
        assert_eq!(texts("en", read), Some(english.clone()));
        assert_eq!(texts("fr", read), Some(english));
        assert_eq!(
            texts("de", read),
            Some(serde_json::json!({ "name": "Der Name", "more": "More" }))
        );
        assert_eq!(texts("de", |_| None), None);
    }

    #[test]
    fn unpacks_into_a_folder_of_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let file = put(dir.path(), &vsix("Pub.ext", "1.2.3"));
        let to = dir.path().join("extensions");
        assert_eq!(unpack(&file, &to, None).unwrap(), "pub.ext-1.2.3");
        assert!(to.join("pub.ext-1.2.3/out/main.js").is_file());
        let read = read_folder(&to.join("pub.ext-1.2.3")).unwrap();
        assert_eq!(read.manifest["name"], "ext");
        assert_eq!(read.nls.unwrap()["name"], "Name");
        // Once more, for a window may use the first.
        assert_eq!(
            unpack(&file, &to, Some(("pub.EXT", "1.2.3"))).unwrap(),
            "pub.ext-1.2.3-1"
        );
        let left = std::fs::read_dir(&to).unwrap().count();
        assert_eq!(left, 2);
    }

    #[test]
    fn says_when_a_file_is_for_another_computer() {
        let dir = tempfile::tempdir().unwrap();
        let made_for = |target: &str| {
            let identity = format!("<PackageManifest>\n<Identity Language=\"en-US\" Id=\"ext\"{target} Publisher=\"Pub\"/>");
            let zip = crate::platform::archive::testing::zip_of(&[
                ("extension.vsixmanifest", &identity, None),
                ("extension/package.json", r#"{"name":"ext"}"#, None),
            ]);
            read_vsix(&put(dir.path(), &zip)).unwrap().other_platform
        };
        assert_eq!(
            made_for(" TargetPlatform=\"solaris-x64\"").as_deref(),
            Some("solaris-x64")
        );
        let own = format!(" TargetPlatform=\"{}\"", registry::platform());
        for target in [&own, " TargetPlatform=\"universal\"", ""] {
            assert_eq!(made_for(target), None);
        }
    }

    #[test]
    fn it_must_be_what_was_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let file = put(dir.path(), &vsix("pub.ext", "1.2.3"));
        let to = dir.path().join("extensions");
        for expect in [("pub.other", "1.2.3"), ("pub.ext", "1.2.4")] {
            assert_eq!(unpack(&file, &to, Some(expect)).unwrap_err().code, "EINVAL");
        }
        assert!(!to.exists());
    }

    #[test]
    fn a_manifest_cannot_name_another_folder() {
        for (publisher, name, version) in [
            ("../x", "ext", "1.0.0"),
            ("pub", "a/b", "1.0.0"),
            ("pub", "ext", "../../1"),
            ("pub", "ext", ""),
            ("", "ext", "1.0.0"),
        ] {
            let manifest =
                serde_json::json!({ "publisher": publisher, "name": name, "version": version });
            assert_eq!(
                identity(&manifest).unwrap_err().code,
                "EINVAL",
                "{publisher} {name} {version}"
            );
        }
    }

    #[test]
    fn other_files_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let zip = crate::platform::archive::testing::zip_of(&[("a", "b", None)]);
        for bytes in [&zip[..], b"text"] {
            let file = put(dir.path(), bytes);
            assert_eq!(read_vsix(&file).unwrap_err().code, "EINVAL");
        }
    }
}
