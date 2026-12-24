//! Single-process Rust + Tauri v2 desktop node skeleton (design v7 §5, addendum 2026-12-16).
//!
//! Tauri and the desktop node share one process. Native child processes (such as
//! the private `cua-driver` daemon) are spawned directly from Rust without
//! `tauri-plugin-shell`.

pub mod audit;
pub mod autostart;
pub mod client;
pub mod clock;
pub mod dedup;
pub mod default_policy;
pub mod desktop;
pub mod executor;
pub mod executors;
pub mod fsutil;
pub mod gate;
pub mod hub_open;
pub mod identity;
pub mod notify;
#[cfg(target_os = "macos")]
pub mod notify_macos;
pub mod pairing;
pub mod permissions;
pub mod picker;
pub mod policy;
pub mod provider_log;
pub mod proxy;
pub mod remote_update;
pub mod screen;
pub mod selfcheck;
pub mod service;
pub mod single_instance;
pub mod tauri_app;
pub mod tray;
pub mod update;

use tinybots_protocol::{Frame, Platform};

pub const NODE_VERSION: &str = env!("CARGO_PKG_VERSION");
/// True only in local end-to-end test copies; release builds never set it.
pub const IS_TEST_BUILD: bool = cfg!(feature = "e2e-isolation");

/// Returns the thin-envelope protocol platform identifier for the current OS.
pub const fn current_platform() -> Platform {
    #[cfg(target_os = "macos")]
    {
        Platform::Macos
    }
    #[cfg(target_os = "windows")]
    {
        Platform::Windows
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Platform::Linux
    }
}

/// Constructs an outbound `hello` handshake frame for this desktop node.
pub fn build_hello_frame(machine_id: impl Into<String>, hub_id: impl Into<String>) -> Frame {
    Frame::Hello {
        m: machine_id.into(),
        hub_id: hub_id.into(),
        platform: current_platform(),
        node_version: NODE_VERSION.to_string(),
    }
}

/// Generates the embedded Tauri v2 application context once for this crate.
pub fn generate_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

/// Starts the single-process Tauri v2 desktop node application.
pub fn run() {
    tauri_app::run();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_frame_builds_and_round_trips() {
        let frame = build_hello_frame("m_01JFK8X9Q2N5M7P3R4T6V8W0YZ", "hub_main");
        assert!(frame.is_node_to_hub());
        assert_eq!(frame.frame_type(), "hello");
        assert_eq!(frame.machine_id(), Some("m_01JFK8X9Q2N5M7P3R4T6V8W0YZ"));

        let json = frame.to_json_string().expect("serialize hello frame");
        let reparsed = Frame::from_json_str(&json).expect("parse hello frame");
        assert_eq!(reparsed, frame);
    }

    #[test]
    fn tauri_context_compiles() {
        let context = generate_context();
        assert_eq!(context.package_info().name, "tinybots");
    }
}
