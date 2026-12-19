//! Local permission engine: fail-closed `settings.toml`, live file/command/
//! agent/cua allow-and-deny enforcement, open-tool reporting, and the
//! settings-window-only writer (design v7 §5.2, §6.3, §9.1; Gate `G-node`).

pub mod commands;
pub mod cua;
pub mod engine;
pub mod folders;
pub mod settings;
pub mod tools;
pub mod watcher;

pub use crate::policy::{Decision, LocalPolicy, ToolSnapshot};
pub use cua::{CuaAvailability, CuaTool};
pub use engine::{EngineOptions, LocalPermissionEngine, PermissionEngine};
pub use settings::{
    AgentsSettings, CommandsSettings, FilesSettings, LimitsSettings, ScreenSettings, Settings,
    SettingsLoad, SettingsState, SettingsStatus, SettingsWriteError, default_settings_path,
    ensure_settings_at_startup, load_settings, load_settings_full, parse_settings,
    validate_settings, write_settings_atomic,
};
pub use watcher::{SettingsWatcher, WatcherOptions};
