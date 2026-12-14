//! Files on the system's clipboard (SRS §4.4), so that they can be copied
//! from the Explorer to Finder and back, and the files that were dropped on
//! the window. Text goes through the clipboard plugin.
//!
//! A web view tells its page the names of files that come from elsewhere, but
//! not where they are. On macOS what is dragged is on a pasteboard of its
//! own, which keeps it until the next drag. On Linux the widget of the web
//! view gets a list of them, and on Windows the page can hand over the files
//! that it got, and the app may ask each for its path.

use std::path::PathBuf;

#[cfg(not(target_os = "macos"))]
use tauri::Manager;
use tauri::{Runtime, State, WebviewWindow};

// Not on the main thread. On Linux the clipboard is asked from who filled it,
// and if that was a page of this app, its main thread has to answer.

/// The files on the clipboard; none if it holds something else.
#[tauri::command(async)]
pub fn clipboard_files() -> Vec<PathBuf> {
    system::files()
}

/// Puts files on the clipboard, in place of what it holds.
#[tauri::command(async)]
pub fn clipboard_set_files(paths: Vec<PathBuf>) -> Result<(), String> {
    system::set_files(&paths)
}

/// The files of the last drag: for a page that something was just dropped on.
/// `drop` is the number under which a page on Windows has handed them over.
#[tauri::command(async)]
pub fn dropped_files<R: Runtime>(
    window: WebviewWindow<R>,
    drops: State<'_, Drops>,
    drop: u32,
) -> Vec<PathBuf> {
    system::dropped(&drops, window.label(), drop)
}

/// What was dragged over each window last, where the system does not keep it.
#[derive(Default)]
pub struct Drops {
    #[cfg(not(target_os = "macos"))]
    last: std::sync::Mutex<std::collections::HashMap<String, (u32, Vec<PathBuf>)>>,
    #[cfg(windows)]
    added: std::sync::Condvar,
}

#[cfg(not(target_os = "macos"))]
impl Drops {
    fn lock(
        &self,
    ) -> std::sync::MutexGuard<'_, std::collections::HashMap<String, (u32, Vec<PathBuf>)>> {
        self.last.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(&self, label: &str, drop: u32, files: Vec<PathBuf>) {
        self.lock().insert(label.to_owned(), (drop, files));
        #[cfg(windows)]
        self.added.notify_all();
    }

    pub fn window_destroyed(&self, label: &str) {
        self.lock().remove(label);
    }
}

/// Notes what is dragged over the window.
#[cfg(target_os = "linux")]
pub fn watch_drops<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    use gtk::prelude::*;
    let (app, label) = (window.app_handle().clone(), window.label().to_owned());
    window.with_webview(move |webview| {
        webview
            .inner()
            .connect_drag_data_received(move |_, _, _, _, data, _, _| {
                // The same signal comes for each kind of data that the drag has.
                if data.data_type().name() != "text/uri-list" {
                    return;
                }
                let files: Vec<PathBuf> = data
                    .uris()
                    .iter()
                    .filter_map(|uri| Some(gtk::glib::filename_from_uri(uri).ok()?.0))
                    .collect();
                // Without any, it is a link to somewhere else.
                app.state::<Drops>().set(&label, 0, files);
            });
    })
}

/// Takes the files that the page hands over: the text `{"dropped": number}`,
/// and the files as objects. Frames in the page cannot send that.
#[cfg(windows)]
pub fn watch_drops<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs,
        ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows_core::{Interface, PWSTR};

    /// The number and the files, or nothing if this is another message.
    fn files_of(
        args: &ICoreWebView2WebMessageReceivedEventArgs,
    ) -> windows_core::Result<Option<(u32, Vec<PathBuf>)>> {
        #[derive(serde::Deserialize)]
        struct Message {
            dropped: u32,
        }
        let mut text = PWSTR::null();
        // SAFETY: each call writes what it gives to a place that is there, and `take_pwstr` frees the texts.
        unsafe {
            if args.TryGetWebMessageAsString(&mut text).is_err() {
                return Ok(None);
            }
            let Ok(Message { dropped }) = serde_json::from_str(&take_pwstr(text)) else {
                return Ok(None);
            };
            let objects = args
                .cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?
                .AdditionalObjects()?;
            let mut count = 0;
            objects.Count(&mut count)?;
            let mut files = Vec::new();
            for index in 0..count {
                let Ok(file) = objects
                    .GetValueAtIndex(index)
                    .and_then(|object| object.cast::<ICoreWebView2File>())
                else {
                    continue;
                };
                let mut path = PWSTR::null();
                file.Path(&mut path)?;
                let path = take_pwstr(path);
                if !path.is_empty() {
                    files.push(crate::platform::paths::spelled(path.into()));
                }
            }
            Ok(Some((dropped, files)))
        }
    }

    let (app, label) = (window.app_handle().clone(), window.label().to_owned());
    window.with_webview(move |webview| {
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            match args.as_ref().map(files_of).transpose() {
                Ok(Some(Some((drop, files)))) => app.state::<Drops>().set(&label, drop, files),
                Ok(_) => {}
                Err(err) => log::warn!("cannot tell where the dropped files are: {err}"),
            }
            Ok(())
        }));
        // SAFETY: this is the thread of the window, and the handler stays as long as the page.
        let added = unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.add_WebMessageReceived(&handler, &mut Default::default()))
        };
        if let Err(err) = added {
            log::error!("files cannot be dropped on the window: {err}");
        }
    })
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

    pub fn dropped(_: &super::Drops, _: &str, _: u32) -> Vec<PathBuf> {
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

    use super::Drops;
    use crate::platform::paths::spelled;

    pub fn files() -> Vec<PathBuf> {
        Clipboard::new()
            .and_then(|mut clipboard| clipboard.get().file_list())
            .unwrap_or_default()
            .into_iter()
            .map(spelled)
            .collect()
    }

    pub fn set_files(paths: &[PathBuf]) -> Result<(), String> {
        Clipboard::new()
            .and_then(|mut clipboard| clipboard.set().file_list(paths))
            .map_err(|err| err.to_string())
    }

    #[cfg(target_os = "linux")]
    pub fn dropped(drops: &Drops, label: &str, _: u32) -> Vec<PathBuf> {
        drops
            .lock()
            .get(label)
            .map(|(_, files)| files.clone())
            .unwrap_or_default()
    }

    /// What the page hands over takes another way than its question, so it may come after it.
    #[cfg(windows)]
    pub fn dropped(drops: &Drops, label: &str, drop: u32) -> Vec<PathBuf> {
        let is_missing = |last: &mut std::collections::HashMap<String, (u32, Vec<PathBuf>)>| {
            last.get(label).is_none_or(|(number, _)| *number != drop)
        };
        let limit = std::time::Duration::from_secs(3);
        let (mut last, _) = drops
            .added
            .wait_timeout_while(drops.lock(), limit, is_missing)
            .unwrap_or_else(|e| e.into_inner());
        match last.remove(label) {
            Some((number, files)) if number == drop => files,
            _ => Vec::new(),
        }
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
