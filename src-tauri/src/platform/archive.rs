//! Unpacking what was downloaded. An archive is somebody else's file: it must
//! not write outside its folder, nor fill the disk.

use std::fs::File;
use std::io::{self, BufReader, Read, Write};
use std::path::Path;

use zip::ZipArchive;

use super::error::{Error, Result};

/// The most that one archive may unpack to.
pub const MAX_UNPACKED: u64 = 4 * 1024 * 1024 * 1024;
const MAX_FILES: usize = 200_000;

/// Compares a download's SHA-256 with the one that was published for it.
pub fn check(hash: &str, expected: Option<&str>) -> Result<()> {
    match expected {
        Some(expected) if !expected.eq_ignore_ascii_case(hash) => Err(Error::new(
            "ECHECKSUM",
            "the download is not the file the registry describes (its checksum differs), so it was deleted",
        )),
        _ => Ok(()),
    }
}

/// Fails once more than `left` bytes were read.
pub struct Limited<R> {
    from: R,
    left: u64,
}

impl<R> Limited<R> {
    pub fn new(from: R, left: u64) -> Self {
        Self { from, left }
    }
}

impl<R: Read> Read for Limited<R> {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        let n = self.from.read(to)?;
        self.left = self.left.checked_sub(n as u64).ok_or_else(|| {
            io::Error::new(io::ErrorKind::FileTooLarge, "there is too much in it")
        })?;
        Ok(n)
    }
}

fn damaged(error: impl std::fmt::Display) -> Error {
    Error::new("EINVAL", format!("cannot unpack the file: {error}"))
}

fn open(file: &Path) -> Result<ZipArchive<BufReader<File>>> {
    ZipArchive::new(BufReader::new(File::open(file)?)).map_err(damaged)
}

/// One file of a zip archive, or None if it is not in there.
pub fn read_entry(file: &Path, name: &str, max: u64) -> Result<Option<Vec<u8>>> {
    let mut zip = open(file)?;
    let Some(index) = zip.index_for_name(name) else {
        return Ok(None);
    };
    let entry = zip.by_index(index).map_err(damaged)?;
    let mut bytes = Vec::new();
    Limited::new(entry, max)
        .read_to_end(&mut bytes)
        .map_err(damaged)?;
    Ok(Some(bytes))
}

/// Unpacks what is in `folder` of a zip archive into `target`, and nothing
/// else. Links are left out: they could lead anywhere.
pub fn unzip_folder(file: &Path, folder: &str, target: &Path, max: u64) -> Result<()> {
    let mut zip = open(file)?;
    if zip.len() > MAX_FILES {
        return Err(damaged("there are too many files in it"));
    }
    let mut left = max;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(damaged)?;
        // None: a name that leads out of the folder, or is absolute.
        let Some(path) = entry.enclosed_name() else {
            continue;
        };
        let Ok(path) = path.strip_prefix(folder) else {
            continue;
        };
        if path.as_os_str().is_empty() || entry.is_symlink() {
            continue;
        }
        let to = target.join(path);
        if entry.is_dir() {
            std::fs::create_dir_all(&to)?;
            continue;
        }
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mode = entry.unix_mode();
        let mut out = File::create(&to)?;
        let copied = io::copy(&mut Limited::new(&mut entry, left), &mut out).map_err(damaged)?;
        out.flush()?;
        left -= copied;
        if mode.is_some_and(|mode| mode & 0o111 != 0) {
            executable(&to)?;
        }
    }
    Ok(())
}

#[cfg(unix)]
pub fn executable(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mut permissions = path.metadata()?.permissions();
    permissions.set_mode(permissions.mode() | 0o755);
    Ok(std::fs::set_permissions(path, permissions)?)
}

#[cfg(not(unix))]
pub fn executable(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(test)]
pub mod testing {
    use std::io::Write;

    /// A zip archive with these files, and with their modes where one is given.
    pub fn zip_of(files: &[(&str, &str, Option<u32>)]) -> Vec<u8> {
        let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, text, mode) in files {
            let mut options = zip::write::SimpleFileOptions::default();
            if let Some(mode) = mode {
                options = options.unix_permissions(*mode);
            }
            out.start_file(*name, options).unwrap();
            out.write_all(text.as_bytes()).unwrap();
        }
        out.finish().unwrap().into_inner()
    }
}

#[cfg(test)]
mod tests {
    use super::testing::zip_of;
    use super::*;

    #[test]
    fn a_wrong_checksum_is_refused() {
        assert!(check("abcd", Some("ABCD")).is_ok());
        assert_eq!(check("abcd", Some("ef01")).unwrap_err().code, "ECHECKSUM");
        assert!(check("abcd", None).is_ok());
    }

    #[test]
    fn unpacks_one_folder_and_nothing_outside_the_target() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.vsix");
        let bytes = zip_of(&[
            ("[Content_Types].xml", "no", None),
            ("extension/package.json", "{}", None),
            ("extension/bin/run", "#!", Some(0o755)),
            ("extension/../../stray", "bad", None),
            ("../stray", "bad", None),
            ("/stray", "bad", None),
            ("extensions/other", "no", None),
        ]);
        std::fs::write(&file, bytes).unwrap();
        let target = dir.path().join("target");
        unzip_folder(&file, "extension", &target, 100).unwrap();
        let names = |path: &Path| -> Vec<String> {
            let mut names: Vec<_> = std::fs::read_dir(path)
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        };
        assert_eq!(names(&target), ["bin", "package.json"]);
        assert_eq!(names(dir.path()), ["a.vsix", "target"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &str| target.join(path).metadata().unwrap().permissions().mode();
            assert_eq!(mode("bin/run") & 0o111, 0o111);
            assert_eq!(mode("package.json") & 0o111, 0);
        }
        assert_eq!(
            read_entry(&file, "extension/package.json", 10).unwrap(),
            Some(b"{}".to_vec())
        );
        assert_eq!(read_entry(&file, "extension/none", 10).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn links_are_left_out() {
        let dir = tempfile::tempdir().unwrap();
        let mut out = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        out.add_symlink(
            "extension/out",
            dir.path().to_string_lossy(),
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        out.start_file(
            "extension/out/stray",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        out.write_all(b"bad").unwrap();
        let file = dir.path().join("a.vsix");
        std::fs::write(&file, out.finish().unwrap().into_inner()).unwrap();
        let target = dir.path().join("target");
        unzip_folder(&file, "extension", &target, 100).unwrap();
        assert!(!dir.path().join("stray").exists());
        assert!(target.join("out/stray").is_file());
    }

    #[test]
    fn too_much_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.vsix");
        let big = "0".repeat(1000);
        std::fs::write(
            &file,
            zip_of(&[("extension/a", &big, None), ("extension/b", &big, None)]),
        )
        .unwrap();
        let try_ = |max| unzip_folder(&file, "extension", &dir.path().join("t"), max);
        assert!(try_(2000).is_ok());
        assert_eq!(try_(1999).unwrap_err().code, "EINVAL");
        assert!(read_entry(&file, "extension/a", 999).is_err());
        std::fs::write(&file, "not a zip").unwrap();
        assert_eq!(try_(2000).unwrap_err().code, "EINVAL");
    }
}
