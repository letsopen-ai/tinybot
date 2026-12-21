//! macOS Accessibility, Screen Recording and Full Disk Access permission
//! reporting and explicit request/settings hooks for the tray and settings
//! window (design v7 §7.4; v1 local permissions 19 December 2026). Nothing in
//! this module prompts on start-up; detection of Full Disk Access only probes a
//! protected file read and never raises a macOS prompt.

use std::ffi::OsString;
use std::fmt;
use std::sync::Arc;

use crate::autostart::HIDDEN_FLAG;

/// Arguments forwarded to a reopened tinybots. Login launches may carry the
/// hidden flag; a manual reopen must come back with its window visible.
fn reopen_forwarded_args(args: impl IntoIterator<Item = OsString>) -> Vec<OsString> {
    let hidden = std::ffi::OsStr::new(HIDDEN_FLAG);
    args.into_iter()
        .filter(|arg| arg.as_os_str() != hidden)
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PermissionKind {
    Accessibility,
    ScreenRecording,
}

impl fmt::Display for PermissionKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Accessibility => write!(f, "Accessibility"),
            Self::ScreenRecording => write!(f, "Screen Recording"),
        }
    }
}

/// Whether this platform and desktop session can support screen control at
/// all. The answer is checked, never assumed: on Windows the daemon must run
/// inside the signed-in desktop session, and on Linux it needs an X11 (or a
/// supported Wayland) desktop. Unsupported means the screen group is reported
/// as unavailable while Files and Commands keep working.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenSupport {
    Supported,
    Unavailable(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PermissionsSnapshot {
    pub accessibility: bool,
    pub screen_recording: bool,
    pub full_disk_access: bool,
}

impl PermissionsSnapshot {
    pub const fn granted() -> Self {
        Self {
            accessibility: true,
            screen_recording: true,
            full_disk_access: true,
        }
    }

    /// Screen permissions needed to start the cua-driver. Full Disk Access is
    /// reported separately and does not gate the screen driver.
    pub fn all_granted(&self) -> bool {
        self.accessibility && self.screen_recording
    }

    pub fn missing(&self) -> Vec<PermissionKind> {
        let mut missing = Vec::new();
        if !self.accessibility {
            missing.push(PermissionKind::Accessibility);
        }
        if !self.screen_recording {
            missing.push(PermissionKind::ScreenRecording);
        }
        missing
    }
}

/// Platform permission hooks. The default implementation calls the macOS TCC
/// APIs; tests inject a fake so no real permission prompt is ever raised.
pub trait PermissionRequester: Send + Sync {
    /// Current state without prompting.
    fn snapshot(&self) -> PermissionsSnapshot;
    /// Explicit tray request for Accessibility (may show the macOS prompt).
    fn request_accessibility(&self) -> PermissionsSnapshot;
    /// Explicit tray request for Screen Recording (may show the macOS prompt).
    fn request_screen_recording(&self) -> PermissionsSnapshot;
    /// Opens System Settings at Privacy & Security > Full Disk Access.
    fn open_full_disk_access_settings(&self) -> Result<(), String>;
    /// Opens System Settings at the page for one screen permission.
    fn open_permission_settings(&self, kind: PermissionKind) -> Result<(), String>;
    /// Reopens the app so macOS can apply a permission change that needs a
    /// fresh process.
    fn reopen_app(&self) -> Result<(), String>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct SystemPermissionRequester;

impl PermissionRequester for SystemPermissionRequester {
    fn snapshot(&self) -> PermissionsSnapshot {
        platform::snapshot()
    }

    fn request_accessibility(&self) -> PermissionsSnapshot {
        platform::request_accessibility()
    }

    fn request_screen_recording(&self) -> PermissionsSnapshot {
        platform::request_screen_recording()
    }

    fn open_full_disk_access_settings(&self) -> Result<(), String> {
        platform::open_full_disk_access_settings()
    }

    fn open_permission_settings(&self, kind: PermissionKind) -> Result<(), String> {
        platform::open_permission_settings(kind)
    }

    fn reopen_app(&self) -> Result<(), String> {
        platform::reopen_app()
    }
}

pub fn default_permission_requester() -> Arc<dyn PermissionRequester> {
    Arc::new(SystemPermissionRequester)
}

/// Whether Full Disk Access is currently present. On macOS this only opens a
/// protected TCC database read-only (no prompt); Full Disk Access does not
/// exist on other platforms, so it is reported as not applicable rather than
/// granted.
pub fn full_disk_access_granted() -> bool {
    #[cfg(target_os = "macos")]
    {
        platform::full_disk_access()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Checks whether this desktop session can support screen control, without
/// starting the daemon and without claiming any permission.
pub fn screen_support() -> ScreenSupport {
    platform::screen_support()
}

/// The plain reason screen control is unavailable, or `None` when the platform
/// supports it (macOS still needs its TCC grants).
pub fn screen_unavailable_reason() -> Option<String> {
    match screen_support() {
        ScreenSupport::Supported => None,
        ScreenSupport::Unavailable(reason) => Some(reason),
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{PermissionsSnapshot, reopen_forwarded_args};
    use std::ffi::c_void;
    use std::fs;
    use std::io;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::ptr;

    #[repr(transparent)]
    #[derive(Clone, Copy)]
    struct CFRef(*const c_void);
    // CoreFoundation objects are used only as immutable constants here.
    unsafe impl Sync for CFRef {}

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: CFRef) -> bool;
        static kAXTrustedCheckOptionPrompt: CFRef;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFDictionaryCreate(
            allocator: CFRef,
            keys: *const CFRef,
            values: *const CFRef,
            num_values: isize,
            key_callbacks: CFRef,
            value_callbacks: CFRef,
        ) -> CFRef;
        fn CFRelease(value: CFRef);
        static kCFBooleanTrue: CFRef;
    }

    fn null_ref() -> CFRef {
        CFRef(ptr::null())
    }

    /// Checks Full Disk Access without prompting by trying to open a protected
    /// TCC database read-only. macOS has no preflight API and this open returns
    /// EPERM instead of showing any prompt.
    pub(super) fn full_disk_access() -> bool {
        let Ok(home) = std::env::var("HOME") else {
            return false;
        };
        let candidates = [
            PathBuf::from(home).join("Library/Application Support/com.apple.TCC/TCC.db"),
            PathBuf::from("/Library/Application Support/com.apple.TCC/TCC.db"),
        ];
        for path in candidates {
            match fs::File::open(&path) {
                Ok(_) => return true,
                Err(err) if err.kind() == io::ErrorKind::PermissionDenied => return false,
                Err(_) => continue,
            }
        }
        false
    }

    /// Screen control on macOS is gated by TCC, which is reported separately and
    /// never assumed.
    pub(super) fn screen_support() -> super::ScreenSupport {
        super::ScreenSupport::Supported
    }

    pub(super) fn snapshot() -> PermissionsSnapshot {
        // These calls only query; none raises a prompt.
        let accessibility = unsafe { AXIsProcessTrusted() };
        let screen_recording = unsafe { CGPreflightScreenCaptureAccess() };
        let full_disk_access = full_disk_access();
        PermissionsSnapshot {
            accessibility,
            screen_recording,
            full_disk_access,
        }
    }

    pub(super) fn open_full_disk_access_settings() -> Result<(), String> {
        open_privacy_pane("Privacy_AllFiles", "Full Disk Access")
    }

    pub(super) fn open_permission_settings(kind: super::PermissionKind) -> Result<(), String> {
        let (pane, label) = match kind {
            super::PermissionKind::Accessibility => ("Privacy_Accessibility", "Accessibility"),
            super::PermissionKind::ScreenRecording => ("Privacy_ScreenCapture", "Screen Recording"),
        };
        open_privacy_pane(pane, label)
    }

    /// Opens a Privacy & Security pane. Every settings request uses this one
    /// helper so a failure always names the page to open by hand.
    fn open_privacy_pane(pane: &str, label: &str) -> Result<(), String> {
        let url = format!("x-apple.systempreferences:com.apple.preference.security?{pane}");
        let status = Command::new("/usr/bin/open")
            .arg(&url)
            .status()
            .map_err(|err| {
                format!(
                    "Could not open System Settings: {err}. Open System Settings → Privacy & Security → {label} yourself."
                )
            })?;
        if status.success() {
            Ok(())
        } else {
            Err(format!(
                "Could not open System Settings. Open System Settings → Privacy & Security → {label} yourself."
            ))
        }
    }

    fn macos_bundle_root(exe: &Path) -> Option<PathBuf> {
        let macos_dir = exe.parent()?;
        if macos_dir.file_name()? != "MacOS" {
            return None;
        }
        let contents_dir = macos_dir.parent()?;
        if contents_dir.file_name()? != "Contents" {
            return None;
        }
        contents_dir.parent().map(Path::to_path_buf)
    }

    pub(super) fn reopen_app() -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|err| {
            format!("Could not reopen tinybots: {err}. Quit tinybots and open it again.")
        })?;
        let args = reopen_forwarded_args(std::env::args_os().skip(1));
        if let Some(bundle) = macos_bundle_root(&exe) {
            let mut command = Command::new("/usr/bin/open");
            command.arg("-n").arg(&bundle);
            if !args.is_empty() {
                command.arg("--args").args(&args);
            }
            let output = command.output().map_err(|err| {
                format!("Could not reopen tinybots: {err}. Quit tinybots and open it again.")
            })?;
            if output.status.success() {
                std::process::exit(0);
            }
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let detail = if detail.is_empty() {
                "macOS could not launch the app".to_string()
            } else {
                detail
            };
            return Err(format!(
                "Could not reopen tinybots: {detail}. Quit tinybots and open it again."
            ));
        }
        let mut command = Command::new(&exe);
        command
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command.spawn().map_err(|err| {
            format!("Could not reopen tinybots: {err}. Quit tinybots and open it again.")
        })?;
        std::process::exit(0);
    }

    pub(super) fn request_accessibility() -> PermissionsSnapshot {
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            // NULL callbacks keep the temporary dictionary non-retaining; both
            // constants live for the lifetime of the process.
            let options = CFDictionaryCreate(
                null_ref(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                null_ref(),
                null_ref(),
            );
            if options.0.is_null() {
                let _ = AXIsProcessTrustedWithOptions(null_ref());
            } else {
                let _ = AXIsProcessTrustedWithOptions(options);
                CFRelease(options);
            }
        }
        snapshot()
    }

    pub(super) fn request_screen_recording() -> PermissionsSnapshot {
        // Apple's CoreGraphics header (CGWindow.h): this prompts only while
        // macOS has no recorded answer. A previously denied process is not
        // re-prompted, so the caller must offer System Settings instead.
        unsafe {
            let _ = CGRequestScreenCaptureAccess();
        }
        snapshot()
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{PermissionsSnapshot, ScreenSupport};

    #[cfg(windows)]
    pub(super) fn screen_support() -> ScreenSupport {
        use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;

        let mut session = 0u32;
        // SAFETY: plain values and one valid out pointer.
        let ok = unsafe { ProcessIdToSessionId(std::process::id(), &mut session) };
        if ok == 0 {
            return ScreenSupport::Unavailable(
                "tinybots could not read which Windows session it runs in, so screen control is not offered. Files and Commands still work."
                    .to_string(),
            );
        }
        windows_support_from(session, windows_session_state(session))
    }

    /// Reads the connection state of this process's own Windows session. A
    /// signed-in Remote Desktop session is a real desktop even though it is not
    /// the console session, while session 0 and disconnected sessions are not.
    #[cfg(windows)]
    fn windows_session_state(session: u32) -> Option<i32> {
        use std::mem::size_of;
        use windows_sys::Win32::System::RemoteDesktop::{
            WTS_CONNECTSTATE_CLASS, WTS_CURRENT_SERVER_HANDLE, WTSConnectState, WTSFreeMemory,
            WTSQuerySessionInformationW,
        };

        let mut buffer: *mut u16 = std::ptr::null_mut();
        let mut bytes = 0u32;
        // SAFETY: a valid out pointer pair; the buffer is freed below.
        let ok = unsafe {
            WTSQuerySessionInformationW(
                WTS_CURRENT_SERVER_HANDLE,
                session,
                WTSConnectState,
                &mut buffer,
                &mut bytes,
            )
        };
        if ok == 0 || buffer.is_null() {
            if !buffer.is_null() {
                // SAFETY: the caller gave us this buffer.
                unsafe { WTSFreeMemory(buffer as *mut std::ffi::c_void) };
            }
            return None;
        }
        if (bytes as usize) < size_of::<WTS_CONNECTSTATE_CLASS>() {
            // SAFETY: the caller gave us this buffer.
            unsafe { WTSFreeMemory(buffer as *mut std::ffi::c_void) };
            return None;
        }
        // SAFETY: WTSConnectState returns one WTS_CONNECTSTATE_CLASS.
        let state = unsafe { *(buffer as *const WTS_CONNECTSTATE_CLASS) };
        // SAFETY: the caller gave us this buffer.
        unsafe { WTSFreeMemory(buffer as *mut std::ffi::c_void) };
        Some(state)
    }

    /// Pure decision used by the Windows check and its test.
    #[cfg(windows)]
    pub(super) fn windows_support_from(session: u32, state: Option<i32>) -> ScreenSupport {
        use windows_sys::Win32::System::RemoteDesktop::{WTSActive, WTSDisconnected, WTSShadow};

        if session == 0 {
            return ScreenSupport::Unavailable(
                "Windows session 0 is not a desktop session, so screen control is not offered. Start tinybots in the signed-in desktop session; Files and Commands still work."
                    .to_string(),
            );
        }
        match state {
            Some(WTSActive) => ScreenSupport::Supported,
            Some(WTSDisconnected) | Some(WTSShadow) => ScreenSupport::Unavailable(
                "This Windows desktop session is disconnected. Screen control returns when you sign in or reconnect; Files and Commands still work."
                    .to_string(),
            ),
            Some(other) => ScreenSupport::Unavailable(format!(
                "This Windows session is not an active desktop (state {other}), so screen control is not offered. Files and Commands still work."
            )),
            None => ScreenSupport::Unavailable(
                "tinybots could not read the state of its Windows session, so screen control is not offered. Files and Commands still work."
                    .to_string(),
            ),
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    pub(super) fn screen_support() -> ScreenSupport {
        let session_type = std::env::var("XDG_SESSION_TYPE").unwrap_or_default();
        let wayland = std::env::var_os("WAYLAND_DISPLAY")
            .filter(|value| !value.is_empty())
            .is_some();
        let x11 = std::env::var_os("DISPLAY")
            .filter(|value| !value.is_empty())
            .is_some();
        linux_support_from(&session_type, wayland, x11)
    }

    /// Pure decision used by the Linux check and its test.
    #[cfg(all(unix, not(target_os = "macos")))]
    pub(super) fn linux_support_from(
        session_type: &str,
        wayland: bool,
        x11: bool,
    ) -> ScreenSupport {
        if session_type.eq_ignore_ascii_case("wayland") || (wayland && !x11) {
            return ScreenSupport::Unavailable(
                "Screen control is unavailable in this Wayland session. This Linux preview only controls the screen on an X11 desktop; Files and Commands still work."
                    .to_string(),
            );
        }
        if !x11 {
            return ScreenSupport::Unavailable(
                "No X11 display was found for this Linux session, so screen control is not offered. Start tinybots in a desktop session; Files and Commands still work."
                    .to_string(),
            );
        }
        ScreenSupport::Supported
    }

    #[cfg(not(any(windows, unix)))]
    pub(super) fn screen_support() -> ScreenSupport {
        ScreenSupport::Unavailable(
            "Screen control is not available on this platform. Files and Commands still work."
                .to_string(),
        )
    }

    /// Windows and Linux have no per-app screen permission. The state is
    /// derived from whether the desktop session can host the driver at all, so
    /// nothing is reported as granted without this check.
    pub(super) fn snapshot() -> PermissionsSnapshot {
        match screen_support() {
            ScreenSupport::Supported => PermissionsSnapshot {
                accessibility: true,
                screen_recording: true,
                full_disk_access: false,
            },
            ScreenSupport::Unavailable(_) => PermissionsSnapshot::default(),
        }
    }

    pub(super) fn request_accessibility() -> PermissionsSnapshot {
        snapshot()
    }

    pub(super) fn request_screen_recording() -> PermissionsSnapshot {
        snapshot()
    }

    pub(super) fn open_full_disk_access_settings() -> Result<(), String> {
        Err(
            "Full Disk Access is a macOS setting; there is nothing to open on this computer."
                .to_string(),
        )
    }

    pub(super) fn open_permission_settings(_kind: super::PermissionKind) -> Result<(), String> {
        Err(
            "This computer has no per-app screen permission to open. Check the Screen tile for its state."
                .to_string(),
        )
    }

    pub(super) fn reopen_app() -> Result<(), String> {
        Err(
            "Reopening tinybots to apply a macOS permission does not apply on this computer."
                .to_string(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn linux_screen_support_requires_a_real_x11_session() {
        use platform::linux_support_from;
        assert_eq!(
            linux_support_from("wayland", false, true),
            ScreenSupport::Unavailable(
                "Screen control is unavailable in this Wayland session. This Linux preview only controls the screen on an X11 desktop; Files and Commands still work."
                    .to_string()
            )
        );
        assert!(matches!(
            linux_support_from("", true, false),
            ScreenSupport::Unavailable(reason) if reason.contains("Wayland")
        ));
        assert!(matches!(
            linux_support_from("", false, false),
            ScreenSupport::Unavailable(reason) if reason.contains("No X11 display")
        ));
        assert_eq!(
            linux_support_from("x11", false, true),
            ScreenSupport::Supported
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_screen_support_uses_the_process_session_state() {
        use platform::windows_support_from;
        use windows_sys::Win32::System::RemoteDesktop::{WTSActive, WTSDisconnected};

        // A Remote Desktop session is active and usable, even though it is not
        // the console session.
        assert_eq!(
            windows_support_from(3, Some(WTSActive)),
            ScreenSupport::Supported
        );
        assert!(matches!(
            windows_support_from(0, Some(WTSActive)),
            ScreenSupport::Unavailable(reason) if reason.contains("session 0")
        ));
        assert!(matches!(
            windows_support_from(3, Some(WTSDisconnected)),
            ScreenSupport::Unavailable(reason) if reason.contains("disconnected")
        ));
        assert!(matches!(
            windows_support_from(3, None),
            ScreenSupport::Unavailable(reason) if reason.contains("could not read")
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_screen_support_is_supported_and_permissions_are_checked_separately() {
        assert_eq!(screen_support(), ScreenSupport::Supported);
        assert!(screen_unavailable_reason().is_none());
    }

    #[test]
    fn reopen_forwarded_args_drop_the_hidden_login_flag() {
        let filtered = reopen_forwarded_args(
            ["--hidden", "--keep", "value"]
                .into_iter()
                .map(OsString::from),
        );
        assert_eq!(
            filtered,
            vec![OsString::from("--keep"), OsString::from("value")]
        );
        assert!(reopen_forwarded_args([OsString::from("--hidden")]).is_empty());
        assert_eq!(
            reopen_forwarded_args([OsString::from("--hidden-other")]),
            vec![OsString::from("--hidden-other")]
        );
    }
}
