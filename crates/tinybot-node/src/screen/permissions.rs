//! macOS Accessibility and Screen Recording permission reporting and explicit
//! request hooks for the tray (design v7 §7.4). Nothing in this module runs on
//! start-up unless the tray calls a `request_*` function.

use std::fmt;
use std::sync::Arc;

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
}

impl PermissionsSnapshot {
    pub const fn granted() -> Self {
        Self {
            accessibility: true,
            screen_recording: true,
        }
    }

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
}

pub fn default_permission_requester() -> Arc<dyn PermissionRequester> {
    Arc::new(SystemPermissionRequester)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::PermissionsSnapshot;
    use std::ffi::c_void;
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

    pub(super) fn snapshot() -> PermissionsSnapshot {
        // These two calls only query; neither raises a prompt.
        let accessibility = unsafe { AXIsProcessTrusted() };
        let screen_recording = unsafe { CGPreflightScreenCaptureAccess() };
        PermissionsSnapshot {
            accessibility,
            screen_recording,
        }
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
}
