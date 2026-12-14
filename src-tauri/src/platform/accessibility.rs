//! What helps the user to use the computer, as far as the app does something
//! else for it.

/// Whether a screen reader reads what is on the screen. Nothing where the
/// system does not say: one may.
#[tauri::command]
pub fn screen_reader_on() -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        let workspace = objc2_app_kit::NSWorkspace::sharedWorkspace();
        // SAFETY: a property that has no conditions.
        let on: bool = unsafe { objc2::msg_send![&*workspace, isVoiceOverEnabled] };
        Some(on)
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SystemParametersInfoW, SPI_GETSCREENREADER,
        };
        let mut on: windows_sys::core::BOOL = 0;
        // SAFETY: it writes one BOOL, which is there.
        let known =
            unsafe { SystemParametersInfoW(SPI_GETSCREENREADER, 0, (&raw mut on).cast(), 0) };
        // Narrator does not say that it is on, so "no" means nothing.
        (known != 0 && on != 0).then_some(true)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    // Orca can be started without the desktop knowing, so "no" means nothing.
    status_on_bus().filter(|on| *on)
}

/// What the desktop says about a screen reader, if it says anything.
#[cfg(not(any(target_os = "macos", windows)))]
fn status_on_bus() -> Option<bool> {
    use gtk::gio;
    use gtk::prelude::*;
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?;
    let answer = bus
        .call_sync(
            Some("org.a11y.Bus"),
            "/org/a11y/bus",
            "org.freedesktop.DBus.Properties",
            "Get",
            Some(&("org.a11y.Status", "ScreenReaderEnabled").to_variant()),
            None,
            // Where it does not run, there is no screen reader.
            gio::DBusCallFlags::NO_AUTO_START,
            500,
            gio::Cancellable::NONE,
        )
        .ok()?;
    answer.child_value(0).as_variant()?.get::<bool>()
}
