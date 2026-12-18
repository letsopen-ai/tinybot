//! Local permission engine: fail-closed `settings.toml`, live folder/command/
//! agent/cua enforcement, open-tool reporting, and the tray-only settings
//! writer (design v7 §5.2, §6.3, §9.1; Gate `G-node` engine layer).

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
    AgentsSettings, FolderMode, FolderSettings, LimitsSettings, RunSettings, ScreenSettings,
    Settings, SettingsState, SettingsStatus, SettingsWriteError, default_settings_path,
    load_settings, parse_settings, validate_settings, write_settings_atomic,
};
pub use watcher::{SettingsWatcher, WatcherOptions};
