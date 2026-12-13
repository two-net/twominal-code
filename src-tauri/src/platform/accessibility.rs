//! What helps the user to use the computer, as far as the app does something
//! else for it.

/// Whether a screen reader reads what is on the screen. Where the system does
/// not say, one may.
#[tauri::command]
pub fn screen_reader_on() -> bool {
    #[cfg(target_os = "macos")]
    {
        let workspace = objc2_app_kit::NSWorkspace::sharedWorkspace();
        // SAFETY: a property that has no conditions.
        unsafe { objc2::msg_send![&*workspace, isVoiceOverEnabled] }
    }
    #[cfg(not(target_os = "macos"))]
    true
}
