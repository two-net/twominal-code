//! Puts one version of an agent into its folder: from an archive, from npm
//! or with uv. Each version is complete before `installed.json` names it.
//!
//! What is downloaded is checked against the checksum that was published for
//! it: an archive against that of the agent registry, and the packages of npm,
//! with all that they need, against those of the npm registry. Where there is
//! none, nothing is installed before the user agrees (SEC-5).

use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;

use serde_json::Value;
use zip::read::ExtractOptions;

use super::registry::{RegistryAgent, Source};
use super::{Installed, Progress, Runtime_};
use crate::platform::archive::{self, MAX_UNPACKED};
use crate::platform::error::{Error, Result};
use crate::platform::fs::move_to;
use crate::platform::{child, download, env};

const MAX_DOWNLOAD: u64 = 2 * 1024 * 1024 * 1024;

type Report<'a> = &'a dyn Fn(Progress);

/// Installs `entry` under `dir` and says how it is started.
pub fn install(
    dir: &Path,
    entry: &RegistryAgent,
    allow_unverified: bool,
    in_use: &dyn Fn(&Path) -> bool,
    report: Report<'_>,
) -> Result<Installed> {
    let source = entry.source.clone().ok_or_else(|| {
        Error::new(
            "ENOTSUP",
            format!("{} has no version for this computer", entry.name),
        )
    })?;
    let unchecked = match source {
        Source::Binary { sha256: None, .. } => {
            Some(format!("the registry has no checksum for {}", entry.name))
        }
        // uv can be given checksums, but is not known to look for those of its
        // registry by itself.
        Source::Uv { .. } => Some(format!(
            "{} is installed with uv, and this app cannot check what uv downloads",
            entry.name
        )),
        _ => None,
    };
    if let Some(why) = unchecked.filter(|_| !allow_unverified) {
        return Err(Error::new("ENOCHECKSUM", why));
    }
    let target = dir.join(&entry.id).join(&entry.version);
    if in_use(&target) {
        return Err(Error::new(
            "EBUSY",
            format!(
                "{} {} is running; end its sessions first",
                entry.name, entry.version
            ),
        ));
    }
    // What an earlier try left behind.
    if target.exists() {
        std::fs::remove_dir_all(&target)?;
    }
    std::fs::create_dir_all(&target)?;
    let result = match &source {
        Source::Binary {
            archive,
            cmd,
            sha256,
        } => binary(&target, archive, cmd, sha256.as_deref(), report).map(|p| (p, None)),
        Source::Npm { package } => npm(&target, package, allow_unverified, report),
        Source::Uv { package } => uv(&target, package, report).map(|p| (p, None)),
    };
    let (program, runtime) = result.inspect_err(|_| {
        let _ = std::fs::remove_dir_all(&target);
    })?;
    Ok(Installed {
        name: entry.name.clone(),
        version: entry.version.clone(),
        source,
        program,
        runtime,
        args: entry.args.clone(),
        env: entry.env.clone(),
    })
}

// ---- Archives ----

fn binary(
    target: &Path,
    url: &str,
    cmd: &str,
    sha256: Option<&str>,
    report: Report<'_>,
) -> Result<String> {
    let download = target.join(".download");
    let hash = download::file(url, &download, MAX_DOWNLOAD, |received, total| {
        report(Progress::Download { received, total })
    })?;
    archive::check(&hash, sha256)?;
    report(Progress::Unpack);
    let program = unpack(&download, target, cmd)?;
    let _ = std::fs::remove_file(&download);
    Ok(program)
}

/// The path of the registry's `cmd` inside the version's folder.
fn program_path(cmd: &str) -> Result<PathBuf> {
    let cmd = cmd.replace('\\', "/");
    let path: PathBuf = Path::new(&cmd)
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    let inside = path
        .components()
        .all(|c| matches!(c, Component::Normal(name) if !name.to_string_lossy().contains(':')));
    if path.as_os_str().is_empty() || !inside {
        return Err(Error::new(
            "EINVAL",
            format!("the registry names a program outside the download: {cmd}"),
        ));
    }
    Ok(path)
}

/// Unpacks a download into `target` by what it is, not by what it is called,
/// and gives the program in it. Nothing is written outside `target`.
fn unpack(download: &Path, target: &Path, cmd: &str) -> Result<String> {
    let program = program_path(cmd)?;
    let mut file = File::open(download)?;
    let mut head = Vec::new();
    file.by_ref().take(512).read_to_end(&mut head)?;
    file.seek(SeekFrom::Start(0))?;
    let failed = |e: std::io::Error| Error::new("EIO", format!("cannot unpack the download: {e}"));
    if head.starts_with(b"PK\x03\x04") {
        zip::ZipArchive::new(BufReader::new(file))
            .and_then(|mut zip| {
                zip.extract_with_options(
                    target,
                    ExtractOptions::default().with_size_limit(MAX_UNPACKED),
                )
            })
            .map_err(|e| Error::new("EIO", format!("cannot unpack the download: {e}")))?;
    } else if head.starts_with(&[0x1f, 0x8b]) {
        untar(flate2::read::GzDecoder::new(BufReader::new(file)), target).map_err(failed)?;
    } else if head.starts_with(b"BZh") {
        untar(bzip2::read::BzDecoder::new(BufReader::new(file)), target).map_err(failed)?;
    } else if head.get(257..262) == Some(b"ustar") {
        untar(BufReader::new(file), target).map_err(failed)?;
    } else if head.starts_with(&[0xfd, b'7', b'z', b'X', b'Z'])
        || head.starts_with(&[0x28, 0xb5, 0x2f, 0xfd])
    {
        return Err(Error::new(
            "ENOTSUP",
            "the download is packed in a way this version of the app cannot unpack",
        ));
    } else {
        // The program itself.
        let to = target.join(&program);
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        move_to(download, &to)?;
    }
    let path = target.join(&program);
    let real = path.canonicalize().map_err(|_| {
        Error::new(
            "ENOENT",
            format!("the download has no {}", program.display()),
        )
    })?;
    if !real.is_file() || !real.starts_with(target.canonicalize()?) {
        return Err(Error::new(
            "EINVAL",
            format!("{} is not a program in the download", program.display()),
        ));
    }
    archive::executable(&real)?;
    Ok(relative(&program))
}

fn untar(from: impl Read, target: &Path) -> std::io::Result<()> {
    let mut archive = tar::Archive::new(archive::Limited::new(from, MAX_UNPACKED));
    archive.set_preserve_permissions(false);
    archive.set_preserve_mtime(false);
    // Skips entries that would leave `target`, also through a link.
    archive.unpack(target)
}

/// A relative path with forward slashes, as `installed.json` keeps it.
fn relative(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

// ---- Packages ----

/// Runs a package manager, reporting what it prints.
fn run(
    program: &str,
    args: &[String],
    cwd: &Path,
    extra: HashMap<String, String>,
    report: Report<'_>,
) -> Result<()> {
    let mut cmd = child::command(program, args, &Some(cwd.to_path_buf()), &extra);
    cmd.stdin(Stdio::null());
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Error::new("EIO", format!("cannot start {program}: {e}")))?;
    let (tx, lines) = std::sync::mpsc::channel::<String>();
    let mut threads = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        let tx = tx.clone();
        threads.push(child::forward_lines(stdout, move |l| tx.send(l).is_ok()));
    }
    if let Some(stderr) = child.stderr.take() {
        threads.push(child::forward_lines(stderr, move |l| tx.send(l).is_ok()));
    }
    let mut last: Vec<String> = Vec::new();
    for text in lines {
        if text.trim().is_empty() {
            continue;
        }
        last.push(text.clone());
        if last.len() > 12 {
            last.remove(0);
        }
        report(Progress::Log { text });
    }
    let status = child.wait()?;
    if status.success() {
        return Ok(());
    }
    Err(Error::new(
        "EINSTALL",
        format!("{program} failed:\n{}", last.join("\n")),
    ))
}

/// The name of a package and its version: `@scope/name` and `1.2.3` of `@scope/name@1.2.3`.
fn name_and_version(package: &str) -> (&str, &str) {
    match package.rfind('@') {
        Some(at) if at > 0 => (&package[..at], &package[at + 1..]),
        _ => (package, "*"),
    }
}

/// The packages in a `package-lock.json` for which the npm registry published
/// no checksum. One that comes inside another is checked with that one.
fn without_checksum(lock: &Value) -> BTreeSet<String> {
    let Some(packages) = lock["packages"].as_object() else {
        // From an npm that is older than any Node.js an agent runs on.
        return BTreeSet::from(["all packages".into()]);
    };
    let name = |path: &str| {
        path.rsplit("node_modules/")
            .next()
            .unwrap_or(path)
            .to_owned()
    };
    let without = packages
        .iter()
        .filter(|(path, one)| {
            !path.is_empty()
                && one["inBundle"] != true
                && one["integrity"]
                    .as_str()
                    .is_none_or(|i| i.trim().is_empty())
        })
        .map(|(path, _)| name(path));
    // For one from an address npm makes up a checksum, from whatever is there now.
    let elsewhere = packages.values().flat_map(|one| {
        ["dependencies", "optionalDependencies", "peerDependencies"]
            .into_iter()
            .filter_map(|kind| one[kind].as_object())
            .flatten()
            .filter(|(_, wanted)| {
                wanted
                    .as_str()
                    .is_none_or(|w| !w.starts_with("npm:") && w.contains([':', '/']))
            })
            .map(|(name, _)| name.clone())
    });
    without.chain(elsewhere).collect()
}

/// Finds out what the package needs and which checksums there are, without
/// downloading or running any of it, and then installs exactly that. npm
/// compares each download with its checksum.
fn npm_packages(
    target: &Path,
    package: &str,
    allow_unverified: bool,
    extra: &HashMap<String, String>,
    report: Report<'_>,
) -> Result<()> {
    let (name, version) = name_and_version(package);
    let wanted = serde_json::json!({ "private": true, "dependencies": { name: version } });
    std::fs::write(target.join("package.json"), wanted.to_string())?;
    let npm = |what: &[&str]| {
        let prefix = target.to_string_lossy();
        // Whatever the user's own configuration says.
        let usual = [
            "--prefix",
            &prefix,
            "--no-global",
            "--package-lock",
            "--no-audit",
            "--no-fund",
            "--omit=dev",
        ];
        let args: Vec<String> = what.iter().chain(&usual).map(|a| (*a).to_owned()).collect();
        run("npm", &args, target, extra.clone(), report)
    };
    npm(&["install", "--package-lock-only", "--ignore-scripts"])?;
    let lock: Value = std::fs::read(target.join("package-lock.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or_else(|| Error::new("EINSTALL", "npm did not say what it would install"))?;
    let unchecked = without_checksum(&lock);
    if !unchecked.is_empty() && !allow_unverified {
        return Err(Error::new(
            "ENOCHECKSUM",
            format!(
                "the npm registry has no checksum for {}",
                unchecked.into_iter().collect::<Vec<_>>().join(", ")
            ),
        ));
    }
    npm(&["ci"]).map_err(|e| {
        if !e.message.contains("EINTEGRITY") {
            return e;
        }
        Error::new(
            "ECHECKSUM",
            "a package is not the one that npm describes (its checksum differs), so nothing was installed",
        )
    })
}

fn npm(
    target: &Path,
    package: &str,
    allow_unverified: bool,
    report: Report<'_>,
) -> Result<(String, Option<Runtime_>)> {
    let missing = || {
        Error::new(
            "ENONODE",
            "this agent needs Node.js, which was not found on this computer",
        )
    };
    let node = env::which("node").ok_or_else(missing)?;
    env::which("npm").ok_or_else(missing)?;

    // Packages may run scripts when they are installed, and some put files
    // in the user's home: Grok's replaces the user's own `grok`. Installing
    // an agent here must not change the user's tools, so the scripts get a
    // home of their own, thrown away afterwards. npm itself keeps the user's
    // configuration and cache.
    let home = target.join(".home");
    std::fs::create_dir_all(&home)?;
    let mut extra = HashMap::new();
    let login = env::login_env();
    let home_text = home.to_string_lossy().into_owned();
    for (name, below) in [
        ("HOME", ""),
        ("USERPROFILE", ""),
        ("XDG_CONFIG_HOME", ".config"),
        ("XDG_DATA_HOME", ".local/share"),
    ] {
        if login.contains_key(name) {
            let path = home.join(below);
            extra.insert(name.to_owned(), path.to_string_lossy().into_owned());
        }
    }
    extra.entry("HOME".into()).or_insert(home_text);
    if let Some(real) = login.get("HOME").or_else(|| login.get("USERPROFILE")) {
        let real = Path::new(real);
        let mut keep = |name: &str, path: PathBuf| {
            if !login.keys().any(|key| key.eq_ignore_ascii_case(name)) {
                extra.insert(name.to_owned(), path.to_string_lossy().into_owned());
            }
        };
        keep("npm_config_userconfig", real.join(".npmrc"));
        if !cfg!(windows) {
            keep("npm_config_cache", real.join(".npm"));
        }
    }
    let result = npm_packages(target, package, allow_unverified, &extra, report);
    let _ = std::fs::remove_dir_all(&home);
    result?;

    let (name, _) = name_and_version(package);
    let folder = target.join("node_modules").join(name);
    let manifest: Value = std::fs::read(folder.join("package.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or_else(|| Error::new("ENOENT", format!("npm installed no package named {name}")))?;
    if let Some(needed) = manifest["engines"]["node"].as_str() {
        node_is_new_enough(&node, needed)?;
    }
    let bin = bin_of(&manifest, name)
        .ok_or_else(|| Error::new("ENOENT", format!("{name} has no program to run")))?;
    let program = Path::new("node_modules")
        .join(name)
        .join(program_path(&bin)?);
    let path = target.join(&program);
    let runtime = if is_script(&path)? {
        Some(Runtime_::Node)
    } else {
        archive::executable(&path)?;
        None
    };
    Ok((relative(&program), runtime))
}

/// The program of a package: its only one, or the one named like the package.
fn bin_of(manifest: &Value, name: &str) -> Option<String> {
    let short = name.rsplit('/').next().unwrap_or(name);
    match &manifest["bin"] {
        Value::String(path) => Some(path.clone()),
        Value::Object(map) => map
            .get(short)
            .or_else(|| map.values().next().filter(|_| map.len() == 1))
            .and_then(Value::as_str)
            .map(str::to_owned),
        _ => None,
    }
}

/// Whether Node.js runs this file, rather than the operating system.
fn is_script(path: &Path) -> Result<bool> {
    let mut head = [0u8; 4];
    let n = File::open(path)?.read(&mut head)?;
    let native = match &head[..n] {
        // ELF, Windows, and the kinds of Mach-O.
        [0x7f, b'E', b'L', b'F'] => true,
        [b'M', b'Z', ..] => true,
        [0xcf | 0xce, 0xfa, 0xed, 0xfe] => true,
        [0xca, 0xfe, 0xba, 0xbe | 0xbf] => true,
        _ => false,
    };
    Ok(!native)
}

fn version(text: &str) -> Option<[u32; 3]> {
    let text = text.trim().trim_start_matches('v');
    let mut parts = text
        .split(['-', '+', ' '])
        .next()?
        .split('.')
        .map(|part| part.parse::<u32>().ok());
    Some([
        parts.next()??,
        parts.next().flatten().unwrap_or(0),
        parts.next().flatten().unwrap_or(0),
    ])
}

/// What a range such as `>=22` or `^20.19.0 || >=22.12` asks for at least:
/// the lowest version it names. Ranges this does not understand ask nothing.
fn minimum(range: &str) -> Option<[u32; 3]> {
    range
        .split("||")
        .map(|part| {
            let part = part.trim().trim_start_matches([' ', '>', '=', '^', '~']);
            version(part)
        })
        .collect::<Option<Vec<_>>>()?
        .into_iter()
        .min()
}

fn node_is_new_enough(node: &Path, needed: &str) -> Result<()> {
    let Some(minimum) = minimum(needed) else {
        return Ok(());
    };
    let output = child::command(
        &node.to_string_lossy(),
        &["--version".into()],
        &None,
        &HashMap::new(),
    )
    .stdin(Stdio::null())
    .output()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    match version(&text) {
        Some(found) if found < minimum => Err(Error::new(
            "ENODEVERSION",
            format!(
                "this agent needs Node.js {} or newer; this computer has {}",
                minimum[0],
                text.trim_start_matches('v')
            ),
        )),
        _ => Ok(()),
    }
}

fn uv(target: &Path, package: &str, report: Report<'_>) -> Result<String> {
    env::which("uv").ok_or_else(|| {
        Error::new(
            "ENOUV",
            "this agent needs uv, which was not found on this computer",
        )
    })?;
    let bin = target.join("bin");
    let extra = HashMap::from([
        (
            "UV_TOOL_DIR".to_owned(),
            target.join("tools").to_string_lossy().into_owned(),
        ),
        (
            "UV_TOOL_BIN_DIR".to_owned(),
            bin.to_string_lossy().into_owned(),
        ),
    ]);
    let args: Vec<String> = ["tool", "install", "--no-config", "--", package]
        .iter()
        .map(|a| (*a).to_owned())
        .collect();
    run("uv", &args, target, extra, report)?;
    let name = package
        .split(['=', '@', '[', '<', '>', '~', '!'])
        .next()
        .unwrap_or(package);
    let programs: Vec<String> = std::fs::read_dir(&bin)?
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    let program = programs
        .iter()
        .find(|p| p.trim_end_matches(".exe") == name)
        .or_else(|| programs.first().filter(|_| programs.len() == 1))
        .ok_or_else(|| Error::new("ENOENT", format!("{name} has no program to run")))?;
    Ok(format!("bin/{program}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zip_of(files: &[(&str, &str)]) -> Vec<u8> {
        let files: Vec<_> = files.iter().map(|(n, t)| (*n, *t, None)).collect();
        archive::testing::zip_of(&files)
    }

    /// A tar with the names as given, which `tar::Builder` would refuse.
    fn tar_of(files: &[(&str, &str)]) -> Vec<u8> {
        let mut out = tar::Builder::new(Vec::new());
        for (name, text) in files {
            let mut header = tar::Header::new_ustar();
            header.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
            header.set_size(text.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            out.append(&header, text.as_bytes()).unwrap();
        }
        out.into_inner().unwrap()
    }

    struct Case {
        dir: tempfile::TempDir,
    }

    impl Case {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            std::fs::create_dir(dir.path().join("target")).unwrap();
            Self { dir }
        }
        fn target(&self) -> PathBuf {
            self.dir.path().join("target")
        }
        fn unpack(&self, bytes: &[u8], cmd: &str) -> Result<String> {
            let download = self.target().join(".download");
            std::fs::write(&download, bytes).unwrap();
            unpack(&download, &self.target(), cmd)
        }
        /// Whatever was written next to the target instead of in it.
        fn strays(&self) -> Vec<String> {
            std::fs::read_dir(self.dir.path())
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|name| name != "target")
                .collect()
        }
    }

    #[test]
    fn unpacks_by_content_and_makes_the_program_executable() {
        let gz = |bytes: &[u8]| {
            let mut out = flate2::write::GzEncoder::new(Vec::new(), Default::default());
            out.write_all(bytes).unwrap();
            out.finish().unwrap()
        };
        let bz = |bytes: &[u8]| {
            let mut out = bzip2::write::BzEncoder::new(Vec::new(), Default::default());
            out.write_all(bytes).unwrap();
            out.finish().unwrap()
        };
        // Windows knows a program by its name.
        let name = if cfg!(windows) { "agent.exe" } else { "agent" };
        let inside = format!("pkg/{name}");
        let files = [(inside.as_str(), "run"), ("pkg/data.txt", "data")];
        for bytes in [
            zip_of(&files),
            tar_of(&files),
            gz(&tar_of(&files)),
            bz(&tar_of(&files)),
        ] {
            let case = Case::new();
            let unpacked = case.unpack(&bytes, &format!("./pkg\\{name}"));
            assert_eq!(unpacked.unwrap(), inside);
            let program = case.target().join(&inside);
            assert_eq!(std::fs::read_to_string(&program).unwrap(), "run");
            assert!(env::which(&program.to_string_lossy()).is_some());
        }
        let case = Case::new();
        assert_eq!(
            case.unpack(b"\x7fELF rest", &format!("./{name}")).unwrap(),
            name
        );
        assert!(env::which(&case.target().join(name).to_string_lossy()).is_some());
    }

    #[test]
    fn nothing_leaves_the_folder() {
        let files = [("../stray", "bad"), ("agent", "run")];
        for bytes in [zip_of(&files), tar_of(&files)] {
            let case = Case::new();
            // Refused or skipped, either way nothing is written outside.
            let _ = case.unpack(&bytes, "agent");
            assert!(case.strays().is_empty(), "{:?}", case.strays());
        }
    }

    #[cfg(unix)]
    #[test]
    fn links_do_not_lead_out() {
        let case = Case::new();
        let mut out = tar::Builder::new(Vec::new());
        let mut link = tar::Header::new_ustar();
        link.set_entry_type(tar::EntryType::Symlink);
        link.set_size(0);
        out.append_link(&mut link, "out", case.dir.path()).unwrap();
        out.append_link(&mut link, "sh", "/bin/sh").unwrap();
        let mut file = tar::Header::new_ustar();
        file.set_size(3);
        file.set_mode(0o644);
        out.append_data(&mut file, "out/stray", &b"bad"[..])
            .unwrap();
        let bytes = out.into_inner().unwrap();
        assert!(case.unpack(&bytes, "sh").is_err());
        assert!(case.strays().is_empty());

        let case = Case::new();
        let mut out = tar::Builder::new(Vec::new());
        out.append_link(&mut link, "sh", "/bin/sh").unwrap();
        let bytes = out.into_inner().unwrap();
        assert_eq!(case.unpack(&bytes, "sh").unwrap_err().code, "EINVAL");
    }

    #[test]
    fn the_program_must_be_in_the_download() {
        for cmd in ["", ".", "../agent", "/bin/sh", "a/../../b", "C:\\x.exe"] {
            assert_eq!(program_path(cmd).unwrap_err().code, "EINVAL", "{cmd}");
        }
        assert_eq!(
            program_path("./dist\\a.exe").unwrap(),
            Path::new("dist/a.exe")
        );
        let case = Case::new();
        let bytes = zip_of(&[("other", "x")]);
        assert_eq!(case.unpack(&bytes, "agent").unwrap_err().code, "ENOENT");
        let xz = [0xfd, b'7', b'z', b'X', b'Z', 0];
        assert_eq!(case.unpack(&xz, "agent").unwrap_err().code, "ENOTSUP");
    }

    #[test]
    fn a_missing_checksum_needs_consent() {
        let dir = tempfile::tempdir().unwrap();
        let mut entry = RegistryAgent {
            id: "one".into(),
            name: "One".into(),
            version: "1".into(),
            description: String::new(),
            website: None,
            repository: None,
            authors: Vec::new(),
            license: None,
            source: Some(Source::Binary {
                archive: "https://127.0.0.1:1/one".into(),
                cmd: "one".into(),
                sha256: None,
            }),
            args: Vec::new(),
            env: Default::default(),
        };
        let try_ = |entry: &RegistryAgent, allow, used| {
            install(dir.path(), entry, allow, &|_| used, &|_| {})
                .unwrap_err()
                .code
        };
        assert_eq!(try_(&entry, false, false), "ENOCHECKSUM");
        assert_eq!(try_(&entry, true, true), "EBUSY");
        assert!(!dir.path().join("one").exists());
        // A download that fails leaves nothing behind.
        assert_eq!(try_(&entry, true, false), "ENET");
        assert!(!dir.path().join("one/1").exists());
        entry.source = Some(Source::Uv {
            package: "one==1".into(),
        });
        assert_eq!(try_(&entry, false, false), "ENOCHECKSUM");
        assert!(!dir.path().join("one/1").exists());
        entry.source = None;
        assert_eq!(try_(&entry, true, false), "ENOTSUP");
    }

    #[test]
    fn finds_the_packages_that_npm_cannot_check() {
        let lock = serde_json::json!({ "lockfileVersion": 3, "packages": {
            "": { "dependencies": { "one": "1.0.0" } },
            "node_modules/one": { "resolved": "https://registry.npmjs.org/one/-/one-1.0.0.tgz", "integrity": "sha512-x" },
            "node_modules/one/node_modules/inside": { "version": "1.0.0", "inBundle": true },
        } });
        assert!(without_checksum(&lock).is_empty());
        let mut other = lock.clone();
        let packages = other["packages"].as_object_mut().unwrap();
        packages.insert(
            "node_modules/one/node_modules/@from/git".into(),
            serde_json::json!({ "resolved": "git+ssh://git@example.com/git.git#abc" }),
        );
        packages.insert(
            "node_modules/empty".into(),
            serde_json::json!({ "integrity": " " }),
        );
        packages.insert(
            "node_modules/linked".into(),
            serde_json::json!({ "resolved": "../linked", "link": true }),
        );
        // npm gives this one a checksum of its own making.
        packages.insert(
            "node_modules/asks".into(),
            serde_json::json!({ "integrity": "sha512-y",
                "dependencies": { "usual": "^1.0.0 || 2.x", "another": "npm:@scope/other@1.0.0", "address": "https://example.com/address.tgz" },
                "optionalDependencies": { "short": "someone/short" } }),
        );
        let found: Vec<_> = without_checksum(&other).into_iter().collect();
        assert_eq!(found, ["@from/git", "address", "empty", "linked", "short"]);
        // Nothing is known about what cannot be read.
        assert!(!without_checksum(&serde_json::json!({ "dependencies": {} })).is_empty());
    }

    #[test]
    fn reads_npm_packages() {
        assert_eq!(
            name_and_version("@scope/name@1.2.3"),
            ("@scope/name", "1.2.3")
        );
        assert_eq!(name_and_version("@scope/name"), ("@scope/name", "*"));
        assert_eq!(name_and_version("name@1.0.0"), ("name", "1.0.0"));
        let bin = |bin: Value, name| bin_of(&serde_json::json!({ "bin": bin }), name);
        assert_eq!(bin("a.js".into(), "x").as_deref(), Some("a.js"));
        assert_eq!(
            bin(serde_json::json!({ "other": "b.js" }), "@s/x").as_deref(),
            Some("b.js")
        );
        assert_eq!(
            bin(serde_json::json!({ "y": "b.js", "x": "c.js" }), "@s/x").as_deref(),
            Some("c.js")
        );
        assert_eq!(bin(serde_json::json!({ "y": "b", "z": "c" }), "x"), None);
    }

    #[test]
    fn compares_node_versions() {
        assert_eq!(version("v22.23.2"), Some([22, 23, 2]));
        assert_eq!(version("20"), Some([20, 0, 0]));
        assert_eq!(minimum(">=22"), Some([22, 0, 0]));
        assert_eq!(minimum("^20.19.0 || >=22.12.0"), Some([20, 19, 0]));
        assert_eq!(minimum("*"), None);
        assert_eq!(minimum("lts/*"), None);
    }

    /// Installs from the real registry. Run by hand, for it needs a network:
    /// `AGENTS=claude-acp,codex-acp cargo test -- --ignored --nocapture from_the_registry`
    /// `AGENTS_DIR` keeps them there instead of in a temporary folder.
    #[test]
    #[ignore]
    fn from_the_registry() {
        let temporary = tempfile::tempdir().unwrap();
        let dir = std::env::var("AGENTS_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| temporary.path().to_path_buf());
        let dir = dir.as_path();
        let kept = super::super::registry::load(dir, true, super::super::registry::fetch);
        assert_eq!(kept.error, None);
        let ids = std::env::var("AGENTS").unwrap_or_else(|_| "codex-acp".into());
        for id in ids.split(',') {
            let entry = super::super::registry::entry(dir, id).unwrap();
            let started = std::time::Instant::now();
            let installed = install(dir, &entry, false, &|_| false, &|_| {}).unwrap();
            println!("{id}: {installed:?} in {:?}", started.elapsed());
            let folder = dir.join(id).join(&entry.version);
            assert!(folder.join(&installed.program).is_file());
            let left: Vec<_> = std::fs::read_dir(&folder)
                .unwrap()
                .flatten()
                .map(|e| e.file_name())
                .collect();
            println!("  {left:?}");
        }
    }
}
