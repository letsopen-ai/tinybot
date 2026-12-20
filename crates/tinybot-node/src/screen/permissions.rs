//! macOS Accessibility, Screen Recording and Full Disk Access permission
//! reporting and explicit request/settings hooks for the tray and settings
//! window (design v7 §7.4; v1 local permissions 19 December 2026). Nothing in
//! this module prompts on start-up; detection of Full Disk Access only probes a
//! protected file read and never raises a macOS prompt.

use std::ffi::OsString;
use std::fmt;
use std::sync::Arc;

use crate::autostart::HIDDEN_FLAG;

/// Arguments forwarded to a reopened tinyBot. Login launches may carry the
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
/// protected TCC database read-only (no prompt); other platforms return true.
pub fn full_disk_access_granted() -> bool {
    #[cfg(target_os = "macos")]
    {
        platform::full_disk_access()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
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
            format!("Could not reopen tinyBot: {err}. Quit tinyBot and open it again.")
        })?;
        let args = reopen_forwarded_args(std::env::args_os().skip(1));
        if let Some(bundle) = macos_bundle_root(&exe) {
            let mut command = Command::new("/usr/bin/open");
            command.arg("-n").arg(&bundle);
            if !args.is_empty() {
                command.arg("--args").args(&args);
            }
            let output = command.output().map_err(|err| {
                format!("Could not reopen tinyBot: {err}. Quit tinyBot and open it again.")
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
                "Could not reopen tinyBot: {detail}. Quit tinyBot and open it again."
            ));
        }
        let mut command = Command::new(&exe);
        command
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command.spawn().map_err(|err| {
            format!("Could not reopen tinyBot: {err}. Quit tinyBot and open it again.")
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
    use super::PermissionsSnapshot;

    pub(super) fn snapshot() -> PermissionsSnapshot {
        PermissionsSnapshot::granted()
    }

    pub(super) fn request_accessibility() -> PermissionsSnapshot {
        PermissionsSnapshot::granted()
    }

    pub(super) fn request_screen_recording() -> PermissionsSnapshot {
        PermissionsSnapshot::granted()
    }

    pub(super) fn open_full_disk_access_settings() -> Result<(), String> {
        Ok(())
    }

    pub(super) fn open_permission_settings(_kind: super::PermissionKind) -> Result<(), String> {
        Ok(())
    }

    pub(super) fn reopen_app() -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
