//! What holding a key down does on macOS (SRS VIM-3). The system shows a menu
//! of accented letters instead of repeating the key, so `j` held down would
//! move one line. Vim mode asks for repeating keys, for this app only;
//! without it the app follows the system again.

/// AppKit reads this from the app's own defaults before the system's.
#[cfg(target_os = "macos")]
const PRESS_AND_HOLD: &str = "ApplePressAndHoldEnabled";
/// Says that the value above is ours to take away, not one the user set.
#[cfg(target_os = "macos")]
const SET_BY_VIM_MODE: &str = "TwominalVimKeyRepeat";

/// Makes held keys repeat, or leaves them to the system. Other systems always repeat.
#[tauri::command]
pub fn key_repeat_set(repeat: bool) {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{NSString, NSUserDefaults};

        let defaults = NSUserDefaults::standardUserDefaults();
        let key = NSString::from_str(PRESS_AND_HOLD);
        let ours = NSString::from_str(SET_BY_VIM_MODE);
        if repeat {
            let repeats = defaults.objectForKey(&key).is_some() && !defaults.boolForKey(&key);
            if !repeats {
                defaults.setBool_forKey(false, &key);
                defaults.setBool_forKey(true, &ours);
            }
        } else if defaults.boolForKey(&ours) {
            defaults.removeObjectForKey(&key);
            defaults.removeObjectForKey(&ours);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = repeat;
}
