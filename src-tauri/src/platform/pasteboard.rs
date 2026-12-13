//! Files on the system's clipboard (SRS §4.4), so that they can be copied
//! from the Explorer to Finder and back, and the files that were dropped on
//! the window. Text goes through the clipboard plugin.
//!
//! A web view tells its page the names of files that come from elsewhere, but
//! not where they are. On macOS what is dragged is on a pasteboard of its
//! own, which keeps it until the next drag.

use std::path::PathBuf;

/// The files on the clipboard; none if it holds something else.
#[tauri::command]
pub fn clipboard_files() -> Vec<PathBuf> {
    system::files()
}

/// Puts files on the clipboard, in place of what it holds.
#[tauri::command]
pub fn clipboard_set_files(paths: Vec<PathBuf>) -> Result<(), String> {
    system::set_files(&paths)
}

/// The files of the last drag: for a page that something was just dropped on.
#[tauri::command]
pub fn dropped_files() -> Vec<PathBuf> {
    system::dropped()
}

#[cfg(target_os = "macos")]
mod system {
    use std::path::{Path, PathBuf};

    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, ProtocolObject};
    use objc2::ClassType;
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardNameDrag, NSPasteboardURLReadingFileURLsOnlyKey,
    };
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSURL};
    use tauri::Url;

    use crate::platform::paths::as_on_disk;

    pub fn files() -> Vec<PathBuf> {
        read(&NSPasteboard::generalPasteboard())
    }

    pub fn set_files(paths: &[PathBuf]) -> Result<(), String> {
        write(&NSPasteboard::generalPasteboard(), paths)
    }

    pub fn dropped() -> Vec<PathBuf> {
        // SAFETY: a constant of AppKit.
        read(&NSPasteboard::pasteboardWithName(unsafe {
            NSPasteboardNameDrag
        }))
    }

    pub fn read(pasteboard: &NSPasteboard) -> Vec<PathBuf> {
        let classes = NSArray::from_slice(&[NSURL::class()]);
        let yes = NSNumber::new_bool(true);
        // SAFETY: a constant of AppKit.
        let only_files = unsafe { NSPasteboardURLReadingFileURLsOnlyKey };
        let options =
            NSDictionary::from_slices(&[only_files], &[AsRef::<AnyObject>::as_ref(&*yes)]);
        // SAFETY: the class can be read from a pasteboard, and the option takes a number.
        let found = unsafe { pasteboard.readObjectsForClasses_options(&classes, Some(&options)) };
        found
            .iter()
            .flat_map(|urls| urls.iter())
            .filter_map(|url| url.downcast::<NSURL>().ok())
            // Finder names a file by its number.
            .filter_map(|url| url.filePathURL()?.path())
            .map(|path| as_on_disk(Path::new(&path.to_string())))
            .collect()
    }

    pub fn write(pasteboard: &NSPasteboard, paths: &[PathBuf]) -> Result<(), String> {
        let url = |path: &PathBuf| -> Option<Retained<ProtocolObject<_>>> {
            // As it is: a link stays a link, and is not what it points to.
            let url = match path.is_dir() {
                true => Url::from_directory_path(path),
                false => Url::from_file_path(path),
            };
            let url = NSURL::URLWithString(&NSString::from_str(url.ok()?.as_str()))?;
            Some(ProtocolObject::from_retained(url))
        };
        let urls: Vec<_> = paths.iter().filter_map(url).collect();
        pasteboard.clearContents();
        if urls.len() == paths.len()
            && pasteboard.writeObjects(&NSArray::from_retained_slice(&urls))
        {
            return Ok(());
        }
        Err("The files cannot be put on the clipboard.".to_owned())
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use std::path::PathBuf;

    use arboard::Clipboard;

    pub fn files() -> Vec<PathBuf> {
        Clipboard::new()
            .and_then(|mut clipboard| clipboard.get().file_list())
            .unwrap_or_default()
    }

    pub fn set_files(paths: &[PathBuf]) -> Result<(), String> {
        Clipboard::new()
            .and_then(|mut clipboard| clipboard.set().file_list(paths))
            .map_err(|err| err.to_string())
    }

    /// What is dropped is known to the web view alone.
    pub fn dropped() -> Vec<PathBuf> {
        Vec::new()
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::system::{read, write};
    use objc2_app_kit::NSPasteboard;

    #[test]
    fn files_come_back_as_they_were() {
        // Not the clipboard of whoever runs this.
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a file, ü.txt");
        let folder = dir.path().join("folder");
        let link = dir.path().join("link");
        std::fs::write(&file, "").unwrap();
        std::fs::create_dir(&folder).unwrap();
        std::os::unix::fs::symlink(&folder, &link).unwrap();
        assert!(read(&pasteboard).is_empty());
        let paths = vec![file, folder, link];
        write(&pasteboard, &paths).unwrap();
        assert_eq!(read(&pasteboard), paths);
        pasteboard.clearContents();
        assert!(read(&pasteboard).is_empty());
    }
}
