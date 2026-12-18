//! Updates of the app itself (SRS UPD-1). The newest release on GitHub says in
//! `latest.json` which file it has for each system, with its signature. The
//! file is downloaded into the data folder and checked against the release
//! key below. Restarting installs it: the new app takes the place of this one,
//! or on Windows its installer runs. Where this user cannot replace the app,
//! as with the packages for Linux, the release page is offered instead.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::platform::download;
use crate::platform::error::{Error, Result};
use crate::platform::fs::{blocking, move_to};
use crate::platform::paths::AppPaths;

/// Where the releases are. The update and its manifest come from nowhere else.
const RELEASES: &str = "https://github.com/two-net/twominal-code/releases";
const MANIFEST: &str =
    "https://github.com/two-net/twominal-code/releases/latest/download/latest.json";
/// The public half of the key that releases are signed with, by `tauri signer`.
const RELEASE_KEY: &str = "RWRib0TQSSmpPQKnP+MBhX5rec0RxjPYbEk5ZAf3yaWncFJKMWi87x8m";
/// Only the app as it is released updates itself, not the build to try.
const RELEASED: &str = "com.twominal.code";
/// The update, in the data folder until the app starts again. Each run of the
/// app has a folder in it, named by its process id.
const FOLDER: &str = "update";
const STATE_EVENT: &str = "update-state";
/// An automatic check comes at most once in this time.
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const MAX_MANIFEST: u64 = 1024 * 1024;
const MAX_DOWNLOAD: u64 = 1024 * 1024 * 1024;

/// What the windows show: the Manage menu and the notifications.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Status {
    /// This build does not update itself: a development build, or the one to try.
    Disabled,
    /// Nothing newer is known. `error` says why the last try failed.
    Idle {
        error: Option<String>,
    },
    Checking,
    /// A newer version, to install by hand from its page.
    Available {
        version: String,
        page: String,
    },
    Downloading {
        version: String,
        page: String,
        percent: Option<u8>,
    },
    /// Downloaded and verified: restarting installs it.
    Ready {
        version: String,
        page: String,
    },
}

/// How a newer app takes the place of this one.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Install {
    /// The `.app` that runs, on macOS.
    Bundle(PathBuf),
    /// The AppImage that runs, on Linux.
    AppImage(PathBuf),
    /// The installer that installed it, on Windows.
    Installer,
    /// A package of Linux, or an app in a folder that this user cannot write to.
    ByHand,
}

impl Install {
    /// How the name of the file ends that this kind of app is updated from.
    fn ending(&self) -> Option<&'static str> {
        match self {
            Install::Bundle(_) => Some(".dmg"),
            Install::AppImage(_) => Some(".AppImage"),
            Install::Installer => Some("-setup.exe"),
            Install::ByHand => None,
        }
    }
}

struct Inner {
    status: Status,
    /// When a check last got an answer.
    checked: Option<Instant>,
    /// What restarting installs: the new `.app`, the AppImage or the installer.
    staged: Option<PathBuf>,
}

pub struct Updates {
    install: Option<Install>,
    folder: PathBuf,
    inner: Mutex<Inner>,
}

impl Updates {
    pub fn new<R: Runtime>(app: &AppHandle<R>, paths: &AppPaths) -> Self {
        let released = !cfg!(debug_assertions) && app.config().identifier == RELEASED;
        let install = released
            .then(|| std::env::current_exe().ok())
            .flatten()
            .and_then(|exe| {
                let var = std::env::var_os;
                let appimage = appimage_of(&exe, var("APPIMAGE"), var("APPDIR"));
                install_for(&exe, appimage)
            });
        let folders = paths.data_dir.join(FOLDER);
        let folder = folders.join(std::process::id().to_string());
        let this = folder.clone();
        std::thread::spawn(move || forget_others(&folders, &this));
        let status = match install {
            Some(_) => Status::Idle { error: None },
            None => Status::Disabled,
        };
        Self {
            install,
            folder,
            inner: Mutex::new(Inner {
                status,
                checked: None,
                staged: None,
            }),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Deletes what runs before this one downloaded, installed or not.
fn forget_others(folders: &Path, this: &Path) {
    let Ok(entries) = std::fs::read_dir(folders) else {
        return;
    };
    for entry in entries.flatten().map(|entry| entry.path()) {
        if entry == this {
            continue;
        }
        // A run that ended while it had the disk image open.
        let image = entry.join("image");
        if cfg!(target_os = "macos") && image.exists() {
            let _ = Command::new("/usr/bin/hdiutil")
                .args(["detach", "-quiet", "-force"])
                .arg(&image)
                .output();
        }
        if let Err(err) = remove(&entry) {
            log::warn!("cannot delete {}: {err}", entry.display());
        }
    }
}

/// The AppImage that this app runs from. Its runtime names it in `APPIMAGE`,
/// and mounts it at `APPDIR`. Both are passed on to what it starts, which may
/// be this app when it was installed otherwise: only if the program is in
/// `APPDIR` is the AppImage this app's.
fn appimage_of(
    exe: &Path,
    appimage: Option<OsString>,
    appdir: Option<OsString>,
) -> Option<PathBuf> {
    let (appimage, appdir) = (PathBuf::from(appimage?), PathBuf::from(appdir?));
    (appimage.is_absolute() && appdir.is_absolute() && exe.starts_with(&appdir)).then_some(appimage)
}

/// How the app that runs from `binary` is replaced, if it can update at all.
/// `appimage` is the AppImage that it runs from.
fn install_for(binary: &Path, appimage: Option<PathBuf>) -> Option<Install> {
    if let Some(bundle) = bundle_of(binary) {
        // One that this user did not install, as one of root's, stays as it is.
        return Some(
            if bundle.parent().is_some_and(writable) && writable(bundle) {
                Install::Bundle(bundle.to_path_buf())
            } else {
                Install::ByHand
            },
        );
    }
    if cfg!(target_os = "linux") {
        return Some(match appimage {
            Some(file) if file.parent().is_some_and(writable) => Install::AppImage(file),
            _ => Install::ByHand,
        });
    }
    // A development build on macOS runs outside of a bundle.
    cfg!(windows).then_some(Install::Installer)
}

/// The `.app` a binary is the program of.
fn bundle_of(binary: &Path) -> Option<&Path> {
    let bundle = binary.parent()?.parent()?.parent()?;
    (binary.parent()?.ends_with("Contents/MacOS") && bundle.extension()? == "app").then_some(bundle)
}

#[cfg(unix)]
fn writable(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(path.as_os_str().as_bytes())
        // SAFETY: the path is a valid C string for the length of the call.
        .is_ok_and(|path| unsafe { libc::access(path.as_ptr(), libc::W_OK) } == 0)
}

/// The installer is for this user, in a folder of theirs.
#[cfg(not(unix))]
fn writable(_: &Path) -> bool {
    true
}

/// The name of this system in a manifest, as Tauri's updater has it.
fn target() -> String {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        os => os,
    };
    format!("{os}-{}", std::env::consts::ARCH)
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    #[serde(default)]
    platforms: HashMap<String, Asset>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
struct Asset {
    url: String,
    signature: String,
}

#[derive(Debug, PartialEq, Eq)]
struct Release {
    version: String,
    /// None if the release has no file for this system.
    asset: Option<Asset>,
}

/// The release in a manifest if it is newer than `current`.
fn newer(manifest: &str, current: &semver::Version, target: &str) -> Result<Option<Release>> {
    let manifest: Manifest = serde_json::from_str(manifest)
        .map_err(|err| Error::invalid(format!("the release's latest.json is not right: {err}")))?;
    let version = manifest.version.trim_start_matches('v');
    let parsed = semver::Version::parse(version)
        .map_err(|_| Error::invalid(format!("the release has no version, but {version:?}")))?;
    if parsed <= *current {
        return Ok(None);
    }
    let asset = manifest.platforms.get(target).cloned();
    if let Some(asset) = &asset {
        // Only from the release itself, even with a signature.
        if !asset
            .url
            .starts_with(&format!("{RELEASES}/download/v{version}/"))
        {
            return Err(Error::invalid(format!(
                "the release names a file in another place: {}",
                asset.url
            )));
        }
    }
    Ok(Some(Release {
        version: version.to_owned(),
        asset,
    }))
}

/// The name of the file that a release offers, if it is one that `install`
/// can use: of `version`, of the right kind, and a plain name. It is checked
/// against the signature, and never becomes a path.
fn offered<'a>(url: &'a str, install: &Install, version: &str) -> Result<&'a str> {
    let name = url.rsplit('/').next().unwrap_or(url);
    let plain = name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    let fits = install.ending().is_some_and(|end| name.ends_with(end));
    if plain && fits && name.contains(&format!("_{version}_")) {
        Ok(name)
    } else {
        Err(Error::new(
            "ESIGNATURE",
            format!("the release offers {name:?}, which is not for this app"),
        ))
    }
}

/// Whether `file` was signed with `key` under `name`, which has `version` in it.
/// `signature` is what `tauri signer` writes: minisign's, in base64. Its
/// trusted comment names the file, so that a signature of an older release
/// does not pass for a newer one.
fn verify(
    key: &str,
    mut file: impl Read,
    signature: &str,
    name: &str,
    version: &str,
) -> Result<()> {
    use base64::Engine;
    let bad = |why: String| Error::new("ESIGNATURE", why);
    if !name.contains(&format!("_{version}_")) {
        return Err(bad(format!("{name} is not of version {version}")));
    }
    let key = minisign_verify::PublicKey::from_base64(key).map_err(|err| bad(err.to_string()))?;
    let text = base64::engine::general_purpose::STANDARD
        .decode(signature.trim())
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .ok_or_else(|| bad(format!("the signature of {name} is not readable")))?;
    let signature = minisign_verify::Signature::decode(&text)
        .map_err(|err| bad(format!("the signature of {name}: {err}")))?;
    if !signature
        .trusted_comment()
        .split('\t')
        .any(|part| part == format!("file:{name}"))
    {
        return Err(bad(format!("the signature is not for {name}")));
    }
    let mut verifier = key
        .verify_stream(&signature)
        .map_err(|_| bad(format!("{name} is not signed with the release key")))?;
    let mut buffer = vec![0u8; 128 * 1024];
    loop {
        match file.read(&mut buffer)? {
            0 => break,
            n => verifier.update(&buffer[..n]),
        }
    }
    verifier
        .finalize()
        .map_err(|_| bad(format!("{name} does not fit its signature")))
}

fn set<R: Runtime>(app: &AppHandle<R>, status: Status) {
    app.state::<Updates>().lock().status = status.clone();
    let _ = app.emit(STATE_EVENT, status);
}

#[tauri::command]
pub fn update_state(updates: tauri::State<'_, Updates>) -> Status {
    updates.lock().status.clone()
}

/// Who asks, and so whether to ask GitHub again (`update.mode`).
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum When {
    /// The user: always.
    Now,
    /// The start of the app: unless this run has an answer already.
    Start,
    /// The daily look: unless the last answer is less than a day old.
    Daily,
}

/// Asks the newest release whether it is newer. A newer one that the app can
/// install itself is downloaded at once, while this returns.
#[tauri::command]
pub async fn update_check<R: Runtime>(app: AppHandle<R>, when: When) -> Result<Status> {
    blocking(move || check(&app, when)).await
}

fn check<R: Runtime>(app: &AppHandle<R>, when: When) -> Result<Status> {
    let updates = app.state::<Updates>();
    let Some(install) = updates.install.clone() else {
        return Ok(Status::Disabled);
    };
    {
        let mut inner = updates.lock();
        let busy = matches!(
            inner.status,
            Status::Checking | Status::Downloading { .. } | Status::Ready { .. }
        );
        let answered = match when {
            When::Now => false,
            When::Start => inner.checked.is_some(),
            When::Daily => inner.checked.is_some_and(|at| at.elapsed() < DAY),
        };
        if busy || answered {
            return Ok(inner.status.clone());
        }
        inner.status = Status::Checking;
    }
    let _ = app.emit(STATE_EVENT, Status::Checking);
    let found = download::text(MANIFEST, MAX_MANIFEST)
        .and_then(|text| newer(&text, &app.package_info().version, &target()));
    let release = match found {
        Ok(release) => release,
        Err(err) => {
            set(
                app,
                Status::Idle {
                    error: Some(err.message.clone()),
                },
            );
            return Err(err);
        }
    };
    updates.lock().checked = Some(Instant::now());
    let Some(Release { version, asset }) = release else {
        set(app, Status::Idle { error: None });
        return Ok(Status::Idle { error: None });
    };
    let page = format!("{RELEASES}/tag/v{version}");
    let (install, asset) = match (install, asset) {
        (Install::ByHand, _) | (_, None) => {
            let available = Status::Available { version, page };
            set(app, available.clone());
            return Ok(available);
        }
        (install, Some(asset)) => (install, asset),
    };
    // Before the download, which may end at once and say so.
    let downloading = Status::Downloading {
        version: version.clone(),
        page: page.clone(),
        percent: None,
    };
    set(app, downloading.clone());
    let app = app.clone();
    std::thread::spawn(move || {
        let folder = app.state::<Updates>().folder.clone();
        match fetch(&app, &folder, &install, &asset, &version, &page) {
            Ok(staged) => {
                log::info!("version {version} is ready to install");
                app.state::<Updates>().lock().staged = Some(staged);
                set(&app, Status::Ready { version, page });
            }
            Err(err) => {
                log::error!("cannot download version {version}: {err}");
                set(
                    &app,
                    Status::Idle {
                        error: Some(err.message),
                    },
                );
            }
        }
    });
    Ok(downloading)
}

/// Downloads and verifies the update, and gives what restarting installs.
fn fetch<R: Runtime>(
    app: &AppHandle<R>,
    folder: &Path,
    install: &Install,
    asset: &Asset,
    version: &str,
    page: &str,
) -> Result<PathBuf> {
    let name = offered(&asset.url, install, version)?;
    remove(folder)?;
    std::fs::create_dir_all(folder)?;
    let file = folder.join(format!("update{}", install.ending().unwrap_or_default()));
    let mut told = None;
    download::file(&asset.url, &file, MAX_DOWNLOAD, |received, total| {
        let percent = total
            .filter(|&total| total > 0)
            .map(|total| (received * 100 / total).min(100) as u8);
        if percent != told {
            told = percent;
            let status = Status::Downloading {
                version: version.to_owned(),
                page: page.to_owned(),
                percent,
            };
            set(app, status);
        }
    })?;
    let verified = std::fs::File::open(&file)
        .map_err(Error::from)
        .and_then(|opened| verify(RELEASE_KEY, opened, &asset.signature, name, version));
    if let Err(err) = verified {
        let _ = std::fs::remove_file(&file);
        return Err(err);
    }
    match install {
        Install::Bundle(_) => {
            let unpacked = unpack(&file, folder)?;
            std::fs::remove_file(&file)?;
            Ok(unpacked)
        }
        _ => Ok(file),
    }
}

/// Copies the `.app` out of a disk image, as install.sh does, and checks its seal.
fn unpack(image: &Path, folder: &Path) -> Result<PathBuf> {
    let mount = folder.join("image");
    run(Command::new("/usr/bin/hdiutil")
        .args([
            "attach",
            "-quiet",
            "-nobrowse",
            "-noautoopen",
            "-readonly",
            "-mountpoint",
        ])
        .arg(&mount)
        .arg(image))?;
    let copied = std::fs::read_dir(&mount)
        .map_err(Error::from)
        .and_then(|entries| {
            entries
                .flatten()
                .map(|entry| entry.path())
                .find(|path| path.extension().is_some_and(|ext| ext == "app"))
                .ok_or_else(|| Error::new("ENOENT", "the disk image has no app"))
        })
        .and_then(|app| {
            let to = folder.join(app.file_name().unwrap_or_default());
            run(Command::new("/usr/bin/ditto").arg(&app).arg(&to)).map(|()| to)
        });
    let detach = |force: bool| {
        let mut command = Command::new("/usr/bin/hdiutil");
        command.args(["detach", "-quiet"]).arg(&mount);
        if force {
            command.arg("-force");
        }
        run(&mut command)
    };
    if detach(false).is_err() {
        let _ = detach(true);
    }
    let app = copied?;
    // An app that a sandboxed app wrote may count as from the internet.
    let _ = Command::new("/usr/bin/xattr")
        .args(["-dr", "com.apple.quarantine"])
        .arg(&app)
        .status();
    // macOS calls an app damaged if its seal does not fit what is in it.
    run(Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(&app))
    .map_err(|_| {
        Error::new(
            "ESIGNATURE",
            "the new app's seal does not fit what is in it",
        )
    })?;
    Ok(app)
}

fn run(command: &mut Command) -> Result<()> {
    let output = command.output()?;
    if output.status.success() {
        return Ok(());
    }
    let program = Path::new(command.get_program())
        .file_name()
        .unwrap_or_default()
        .to_string_lossy();
    let said = String::from_utf8_lossy(&output.stderr);
    Err(Error::new(
        "EIO",
        format!("{program} failed: {}", said.trim()),
    ))
}

/// What the app does once the update is in place.
pub enum Then {
    /// Start again: the new app is where this one was.
    Restart,
    /// Only end: the installer starts the new app.
    Exit,
}

/// Whether restarting has something to install.
pub fn ready<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.state::<Updates>().lock().staged.is_some()
}

/// Puts the downloaded update in place of this app, after every window saved.
pub fn install<R: Runtime>(app: &AppHandle<R>) -> Result<Then> {
    let updates = app.state::<Updates>();
    let staged = updates
        .lock()
        .staged
        .take()
        .ok_or_else(|| Error::new("ENOENT", "there is no update to install"))?;
    match updates.install.as_ref() {
        Some(Install::Bundle(bundle)) => replace(&staged, bundle).map(|()| Then::Restart),
        Some(Install::AppImage(file)) => replace(&staged, file).map(|()| Then::Restart),
        Some(Install::Installer) => {
            // Passive: a window with progress and no questions. `/R` starts the
            // app after it, and `/UPDATE` keeps what an update keeps.
            Command::new(&staged)
                .args(["/P", "/UPDATE", "/R"])
                .spawn()?;
            Ok(Then::Exit)
        }
        Some(Install::ByHand) | None => Err(Error::new(
            "ENOTSUP",
            "this app cannot install updates itself",
        )),
    }
}

/// Puts `new` where `old` is: the new file or folder first goes next to the
/// old one, in case it is on another disk, and then they change places.
fn replace(new: &Path, old: &Path) -> Result<()> {
    let name = old
        .file_name()
        .ok_or_else(|| Error::invalid(format!("{} has no name", old.display())))?
        .to_string_lossy();
    // Of this run, so that what another left that cannot be deleted is no obstacle.
    let pid = std::process::id();
    let next = old.with_file_name(format!(".{name}.{pid}.new"));
    let previous = old.with_file_name(format!(".{name}.{pid}.old"));
    if move_to(new, &next).is_err() {
        if let Err(err) = copy(new, &next) {
            let _ = remove(&next);
            return Err(err);
        }
    }
    // An AppImage has to stay a program.
    if old.is_file() {
        std::fs::set_permissions(&next, std::fs::metadata(old)?.permissions())?;
    }
    move_to(old, &previous)?;
    if let Err(err) = move_to(&next, old) {
        let _ = move_to(&previous, old);
        let _ = remove(&next);
        return Err(err.into());
    }
    // The app that runs keeps what it has open.
    if let Err(err) = remove(&previous) {
        log::warn!("cannot delete the old app: {err}");
    }
    Ok(())
}

fn remove(path: &Path) -> Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => std::fs::remove_dir_all(path)?,
        Ok(_) => std::fs::remove_file(path)?,
        Err(_) => {}
    }
    Ok(())
}

/// A copy to another disk: a file, or an app with its links and seal.
fn copy(from: &Path, to: &Path) -> Result<()> {
    if from.is_dir() {
        return run(Command::new("/usr/bin/ditto").arg(from).arg(to));
    }
    std::fs::copy(from, to)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A key made for these tests only, and what it signed: "hello update\n",
    /// under the name below.
    const TEST_KEY: &str = "RWSqtOUfapNQsst4TtZlRTAz3YhOyibLTIl9pTCsImIQDYeA+0WK7CiU";
    const SIGNED: &[u8] = b"hello update\n";
    const NAME: &str = "Twominal-Code_9.9.9_aarch64.dmg";
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTcXRPVWZhcE5Rc3R0ZExBM3VIcEIwS3BkbjVOcHlxcG1pZy9GZzBOc0FVMWRSLzFiZjR1ZUtaZWZoM1ZIR245ZU9ubndKdlppdGpiMS95U2JSbmNQRVk1WVE5S0dJemdNPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NTk2MDcxCWZpbGU6VHdvbWluYWwtQ29kZV85LjkuOV9hYXJjaDY0LmRtZwo0K2hROGN5ZEc2STlZamtITHNKREdVbVk3MWdTSkxBYlIxQUFPUFZGbHRSemF5bHFEclJEWEtic1Ziem9ocHFYeGNHNkVDc1VORG9BVTJNUVd0U0dBdz09Cg==";

    // UPD-1
    #[test]
    fn only_what_the_release_key_signed_is_installed() {
        assert_eq!(verify(TEST_KEY, SIGNED, SIGNATURE, NAME, "9.9.9"), Ok(()));
        let code = |result: Result<()>| result.unwrap_err().code;
        // Another file, or the right one signed with another key.
        assert_eq!(
            code(verify(
                TEST_KEY,
                &b"hello update!\n"[..],
                SIGNATURE,
                NAME,
                "9.9.9"
            )),
            "ESIGNATURE"
        );
        assert_eq!(
            code(verify(RELEASE_KEY, SIGNED, SIGNATURE, NAME, "9.9.9")),
            "ESIGNATURE"
        );
        // The signature of one file for another, or of an older version for a newer one.
        assert_eq!(
            code(verify(
                TEST_KEY,
                SIGNED,
                SIGNATURE,
                "Twominal-Code_9.9.9_x64-setup.exe",
                "9.9.9"
            )),
            "ESIGNATURE"
        );
        assert_eq!(
            code(verify(TEST_KEY, SIGNED, SIGNATURE, NAME, "10.0.0")),
            "ESIGNATURE"
        );
        assert_eq!(
            code(verify(TEST_KEY, SIGNED, "not base64", NAME, "9.9.9")),
            "ESIGNATURE"
        );
        assert_eq!(
            code(verify(TEST_KEY, SIGNED, "", NAME, "9.9.9")),
            "ESIGNATURE"
        );
    }

    #[test]
    fn the_release_key_can_be_read() {
        assert!(minisign_verify::PublicKey::from_base64(RELEASE_KEY).is_ok());
    }

    // UPD-1
    #[test]
    fn only_a_newer_release_counts_and_only_from_its_own_page() {
        let current = semver::Version::new(0, 6, 0);
        let manifest = |version: &str, url: &str| {
            serde_json::json!({
                "version": version,
                "notes": "",
                "pub_date": "2026-12-18T00:00:00Z",
                "platforms": { "darwin-aarch64": { "url": url, "signature": "sig" } },
            })
            .to_string()
        };
        let url = "https://github.com/two-net/twominal-code/releases/download/v0.7.0/Twominal-Code_0.7.0_aarch64.dmg";
        assert_eq!(
            newer(&manifest("0.7.0", url), &current, "darwin-aarch64").unwrap(),
            Some(Release {
                version: "0.7.0".into(),
                asset: Some(Asset {
                    url: url.into(),
                    signature: "sig".into()
                }),
            })
        );
        assert_eq!(
            newer(&manifest("v0.7.0", url), &current, "darwin-aarch64")
                .unwrap()
                .unwrap()
                .version,
            "0.7.0"
        );
        // Nothing for this system: the page is offered.
        assert_eq!(
            newer(&manifest("0.7.0", url), &current, "linux-x86_64")
                .unwrap()
                .unwrap()
                .asset,
            None
        );
        for same_or_older in ["0.6.0", "0.5.9", "0.6.0-rc.1"] {
            assert_eq!(
                newer(&manifest(same_or_older, url), &current, "darwin-aarch64").unwrap(),
                None
            );
        }
        for elsewhere in [
            "https://example.com/Twominal-Code_0.7.0_aarch64.dmg",
            "http://github.com/two-net/twominal-code/releases/download/v0.7.0/Twominal-Code_0.7.0_aarch64.dmg",
            "https://github.com/two-net/twominal-code/releases/download/v0.6.0/Twominal-Code_0.6.0_aarch64.dmg",
        ] {
            assert_eq!(newer(&manifest("0.7.0", elsewhere), &current, "darwin-aarch64").unwrap_err().code, "EINVAL");
        }
        assert_eq!(
            newer("{}", &current, "darwin-aarch64").unwrap_err().code,
            "EINVAL"
        );
        assert_eq!(
            newer(&manifest("seven", url), &current, "darwin-aarch64")
                .unwrap_err()
                .code,
            "EINVAL"
        );
    }

    // UPD-1
    #[test]
    fn only_a_file_of_the_right_kind_and_version_is_downloaded_and_never_by_its_path() {
        let base = "https://github.com/two-net/twominal-code/releases/download/v0.7.0/";
        let bundle = Install::Bundle(PathBuf::from("/Applications/Twominal Code.app"));
        let appimage = Install::AppImage(PathBuf::from("/home/u/Twominal.AppImage"));
        assert_eq!(
            offered(
                &format!("{base}Twominal-Code_0.7.0_aarch64.dmg"),
                &bundle,
                "0.7.0"
            ),
            Ok("Twominal-Code_0.7.0_aarch64.dmg")
        );
        assert!(offered(
            &format!("{base}Twominal-Code_0.7.0_x64-setup.exe"),
            &Install::Installer,
            "0.7.0"
        )
        .is_ok());
        assert!(offered(
            &format!("{base}Twominal-Code_0.7.0_amd64.AppImage"),
            &appimage,
            "0.7.0"
        )
        .is_ok());
        for (name, install) in [
            // Another system's file, signed as it may be.
            ("Twominal-Code_0.7.0_aarch64.dmg", &appimage),
            ("Twominal-Code_0.7.0_x64-setup.exe", &bundle),
            // Another version.
            ("Twominal-Code_0.6.0_aarch64.dmg", &bundle),
            // Names that a path on Windows would take out of the folder.
            ("..\\..\\.gitconfig_0.7.0_.dmg", &bundle),
            ("C:x_0.7.0_.dmg", &bundle),
            ("x_0.7.0_%2F.dmg", &bundle),
            ("Twominal-Code_0.7.0_aarch64.dmg", &Install::ByHand),
        ] {
            assert_eq!(
                offered(&format!("{base}{name}"), install, "0.7.0")
                    .unwrap_err()
                    .code,
                "ESIGNATURE",
                "{name}"
            );
        }
    }

    // Paths of Linux, which are not whole paths on Windows.
    #[cfg(unix)]
    #[test]
    fn an_appimage_counts_only_if_this_app_runs_from_it() {
        let os = |text: &str| Some(OsString::from(text));
        let exe = Path::new("/tmp/.mount_TwominXYZ/usr/bin/twominal-code");
        assert_eq!(
            appimage_of(
                exe,
                os("/home/u/Twominal.AppImage"),
                os("/tmp/.mount_TwominXYZ")
            ),
            Some(PathBuf::from("/home/u/Twominal.AppImage"))
        );
        // A package of Linux, started from another app's AppImage, as from its terminal.
        let installed = Path::new("/usr/bin/twominal-code");
        assert_eq!(
            appimage_of(
                installed,
                os("/home/u/Cursor.AppImage"),
                os("/tmp/.mount_CursorABC")
            ),
            None
        );
        assert_eq!(
            appimage_of(installed, os("/home/u/Cursor.AppImage"), None),
            None
        );
        assert_eq!(
            appimage_of(exe, os("Twominal.AppImage"), os("/tmp/.mount_TwominXYZ")),
            None
        );
        assert_eq!(appimage_of(exe, None, os("/tmp/.mount_TwominXYZ")), None);
    }

    #[test]
    fn a_run_deletes_what_others_downloaded_and_keeps_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let this = dir.path().join("200");
        for run in ["100", "200"] {
            std::fs::create_dir_all(dir.path().join(run).join("Twominal Code.app/Contents"))
                .unwrap();
        }
        std::fs::write(dir.path().join("stray"), "").unwrap();
        forget_others(dir.path(), &this);
        let left: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .collect();
        assert_eq!(left, [this]);
        forget_others(&dir.path().join("missing"), &dir.path().join("missing/1"));
    }

    #[test]
    fn systems_have_the_names_of_tauris_updater() {
        let name = target();
        assert!(
            [
                "darwin-aarch64",
                "darwin-x86_64",
                "windows-x86_64",
                "linux-x86_64",
                "linux-aarch64"
            ]
            .contains(&name.as_str()),
            "{name}"
        );
    }

    #[test]
    fn an_app_is_replaced_where_it_is_or_by_hand() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("Twominal Code.app");
        std::fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
        let binary = bundle.join("Contents/MacOS/twominal-code");
        assert_eq!(
            install_for(&binary, None),
            Some(Install::Bundle(bundle.clone()))
        );
        // One that this user may not change, as one of root's, by hand.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |mode| {
                std::fs::set_permissions(&bundle, std::fs::Permissions::from_mode(mode)).unwrap()
            };
            mode(0o555);
            // SAFETY: no arguments, and it cannot fail.
            if unsafe { libc::geteuid() } != 0 {
                assert_eq!(install_for(&binary, None), Some(Install::ByHand));
            }
            mode(0o755);
        }
        let elsewhere = dir.path().join("target/release/twominal-code");
        let appimage = dir.path().join("Twominal Code.AppImage");
        let expected = if cfg!(target_os = "linux") {
            Some(Install::AppImage(appimage.clone()))
        } else if cfg!(windows) {
            Some(Install::Installer)
        } else {
            None
        };
        assert_eq!(install_for(&elsewhere, Some(appimage)), expected);
        if cfg!(target_os = "linux") {
            assert_eq!(install_for(&elsewhere, None), Some(Install::ByHand));
        }
    }

    // UPD-1
    #[test]
    fn the_new_app_takes_the_place_of_the_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("Twominal Code.app");
        std::fs::create_dir_all(old.join("Contents")).unwrap();
        std::fs::write(old.join("Contents/version"), "0.6.0").unwrap();
        let staged = dir.path().join("update/Twominal Code.app");
        std::fs::create_dir_all(staged.join("Contents")).unwrap();
        std::fs::write(staged.join("Contents/version"), "0.7.0").unwrap();
        replace(&staged, &old).unwrap();
        assert_eq!(
            std::fs::read_to_string(old.join("Contents/version")).unwrap(),
            "0.7.0"
        );
        assert!(!staged.exists());
        let mut left: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        left.sort();
        assert_eq!(left, ["Twominal Code.app", "update"]);

        // A file keeps who may run it.
        let file = dir.path().join("Twominal Code.AppImage");
        std::fs::write(&file, "old").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let new = dir.path().join("update/new.AppImage");
        std::fs::write(&new, "new").unwrap();
        replace(&new, &file).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o755
            );
        }

        // What cannot be put in place leaves the old app as it was.
        let missing = dir.path().join("update/gone.AppImage");
        assert!(replace(&missing, &file).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
    }
}
