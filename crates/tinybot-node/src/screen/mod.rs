//! Embedded private `cua-driver` host and screen tool executor (design v7 §7).

pub mod executor;
pub mod host;
pub mod mcp;
pub mod permissions;
pub mod screenshot;

pub use executor::{MAX_STRUCTURED_BYTES, MAX_TEXT_BYTES, ScreenExecutor};
pub use host::{
    PINNED_CUA_SHA, PINNED_CUA_TAG, PINNED_DRIVER_VERSION, ScreenHost, ScreenHostConfig,
    ScreenState, ScreenStatus, bundled_driver_path, pinned_driver_sha256,
};
pub use permissions::{
    PermissionKind, PermissionRequester, PermissionsSnapshot, ScreenSupport,
    SystemPermissionRequester, full_disk_access_granted, screen_support,
    screen_unavailable_reason,
};
pub use screenshot::{
    DownsampleError, DownsampledImage, MAX_FRAME_BYTES, MAX_LONG_EDGE_PX, downsample_screenshot,
};
