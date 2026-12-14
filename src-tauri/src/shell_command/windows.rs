//! Windows: add the install folder, which holds `twc.exe`, to the user's
//! `Path` (`HKCU\Environment`), then tell running programs that the
//! environment changed.

use std::borrow::Cow;
use std::io::ErrorKind;

use tauri::Runtime;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
};
use winreg::enums::{RegType, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
use winreg::{RegKey, RegValue};

use crate::t;

use super::{launcher_path, path_list, Dialogs, Outcome};

const ENVIRONMENT: &str = "Environment";
const PATH: &str = "Path";

pub fn install<R: Runtime>(_dialogs: &Dialogs<R>) -> Outcome {
    let dir = launcher_dir()?;
    let key = environment_key()?;
    let (current, value_type) = read_path(&key)?;
    match path_list::add(&current, &dir) {
        None => Ok(Some(t!(
            "The 'twc' command is already on your PATH ({0}).",
            dir
        ))),
        Some(updated) => {
            write_path(&key, &updated, value_type)?;
            announce_environment_change();
            Ok(Some(t!("{0} was added to your PATH.\n\nOpen a new terminal and run 'twc .' to open the current folder.", dir)))
        }
    }
}

pub fn uninstall<R: Runtime>(_dialogs: &Dialogs<R>) -> Outcome {
    let dir = launcher_dir()?;
    let key = environment_key()?;
    let (current, value_type) = read_path(&key)?;
    match path_list::remove(&current, &dir) {
        None => Ok(Some(t!("{0} is not on your PATH.", dir))),
        Some(updated) => {
            write_path(&key, &updated, value_type)?;
            announce_environment_change();
            Ok(Some(t!(
                "{0} was removed from your PATH. Terminals opened from now on won't find 'twc'.",
                dir
            )))
        }
    }
}

fn launcher_dir() -> Result<String, String> {
    let launcher = launcher_path()?;
    launcher
        .parent()
        .map(|dir| dir.to_string_lossy().into_owned())
        .ok_or_else(|| t!("{0} has no parent folder.", launcher.display()))
}

fn environment_key() -> Result<RegKey, String> {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(ENVIRONMENT, KEY_READ | KEY_WRITE)
        .map_err(|e| t!("Cannot open HKEY_CURRENT_USER\\{0}: {1}", ENVIRONMENT, e))
}

/// Reads `Path` as stored, without expanding `%VARIABLES%`, and keeps its
/// type so that writing it back changes nothing but our entry.
fn read_path(key: &RegKey) -> Result<(String, RegType), String> {
    match key.get_raw_value(PATH) {
        Ok(value) => match value.vtype {
            RegType::REG_SZ | RegType::REG_EXPAND_SZ => Ok((decode(&value.bytes), value.vtype)),
            other => Err(t!(
                "Your PATH is stored with the unexpected type {0}, so it was not changed.",
                format!("{other:?}")
            )),
        },
        Err(e) if e.kind() == ErrorKind::NotFound => Ok((String::new(), RegType::REG_EXPAND_SZ)),
        Err(e) => Err(t!("Cannot read your PATH: {0}", e)),
    }
}

fn write_path(key: &RegKey, value: &str, vtype: RegType) -> Result<(), String> {
    let value = RegValue {
        bytes: Cow::Owned(encode(value)),
        vtype,
    };
    key.set_raw_value(PATH, &value)
        .map_err(|e| t!("Cannot change your PATH: {0}", e))
}

/// UTF-16LE registry string, without its terminating NULs.
fn decode(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .collect();
    let end = units.iter().rposition(|&u| u != 0).map_or(0, |i| i + 1);
    String::from_utf16_lossy(&units[..end])
}

fn encode(value: &str) -> Vec<u8> {
    value
        .encode_utf16()
        .chain(std::iter::once(0))
        .flat_map(u16::to_le_bytes)
        .collect()
}

/// Lets Explorer pass the new PATH to programs started from now on.
fn announce_environment_change() {
    let area: Vec<u16> = ENVIRONMENT
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: `area` is a NUL-terminated UTF-16 string that outlives the
    // call; the result pointer may be null.
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            area.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            5000,
            std::ptr::null_mut(),
        );
    }
}
