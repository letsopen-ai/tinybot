//! Local `settings.toml` schema, fail-closed loader, and the safe writer used
//! only by the local tray UI (design v7 §5.2, §9.1).
//!
//! The loader is intentionally cache-free: every call re-reads the file from
//! disk and returns a closed (all groups off) `Settings::default()` value if
//! anything is wrong. There is no path from a Hub frame to the writer in this
//! module; the writer exists only for the future local tray UI (#18).

use std::collections::BTreeSet;
use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

pub const DEFAULT_CONCURRENCY: usize = 1;
pub const DEFAULT_RUN_TIMEOUT_MIN: u32 = 10;
pub const DEFAULT_AGENT_TIMEOUT_MIN: u32 = 30;
pub const DEFAULT_APPS_DENY: &[&str] = &["1Password", "Keychain Access"];

const SETTINGS_FILE_NAME: &str = "settings.toml";

/// Top-level `settings.toml` (v7 §5.2). Unknown keys and wrong types are
/// rejected by serde so the fail-closed loader can close every group.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Settings {
    pub limits: LimitsSettings,
    pub screen: ScreenSettings,
    pub folders: Vec<FolderSettings>,
    pub run: RunSettings,
    pub agents: AgentsSettings,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct LimitsSettings {
    pub concurrency: usize,
}

impl Default for LimitsSettings {
    fn default() -> Self {
        Self {
            concurrency: DEFAULT_CONCURRENCY,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct ScreenSettings {
    pub enabled: bool,
    pub apps_allow: Vec<String>,
    pub apps_deny: Vec<String>,
}

impl Default for ScreenSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            apps_allow: Vec::new(),
            apps_deny: default_apps_deny(),
        }
    }
}

fn default_apps_deny() -> Vec<String> {
    DEFAULT_APPS_DENY
        .iter()
        .map(|value| (*value).to_string())
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderMode {
    Ro,
    Rw,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FolderSettings {
    pub alias: String,
    pub path: String,
    pub mode: FolderMode,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct RunSettings {
    pub enabled: bool,
    pub allow: Vec<String>,
    pub timeout_min: u32,
}

impl Default for RunSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            allow: Vec::new(),
            timeout_min: DEFAULT_RUN_TIMEOUT_MIN,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct AgentsSettings {
    pub codex: bool,
    pub claude: bool,
    pub timeout_min: u32,
}

impl Default for AgentsSettings {
    fn default() -> Self {
        Self {
            codex: false,
            claude: false,
            timeout_min: DEFAULT_AGENT_TIMEOUT_MIN,
        }
    }
}

/// Plain-language status for the future tray UI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsStatus {
    pub valid: bool,
    pub reason: Option<String>,
}

/// Result of a fail-closed settings read. `settings` is always safe to use:
/// it is either the parsed file or `Settings::default()` (all groups off).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsState {
    pub settings: Settings,
    pub valid: bool,
    pub reason: Option<String>,
}

impl SettingsState {
    pub fn closed(reason: impl Into<String>) -> Self {
        Self {
            settings: Settings::default(),
            valid: false,
            reason: Some(reason.into()),
        }
    }

    pub fn status(&self) -> SettingsStatus {
        SettingsStatus {
            valid: self.valid,
            reason: self.reason.clone(),
        }
    }
}

/// Returns the standard per-OS config path for `settings.toml`.
///
/// This does not create or read anything; tests and the tray can inject a
/// different path through `EngineOptions::settings_path`.
pub fn default_settings_path() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        path_from_home(
            &["Library", "Application Support", "tinyBot"],
            SETTINGS_FILE_NAME,
        )
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return Some(
                PathBuf::from(appdata)
                    .join("tinyBot")
                    .join(SETTINGS_FILE_NAME),
            );
        }
        path_from_home(&["AppData", "Roaming", "tinyBot"], SETTINGS_FILE_NAME)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME")
            && !xdg.is_empty()
        {
            return Some(PathBuf::from(xdg).join("tinyBot").join(SETTINGS_FILE_NAME));
        }
        path_from_home(&[".config", "tinyBot"], SETTINGS_FILE_NAME)
    }
}

fn path_from_home(segments: &[&str], file_name: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    let mut path = PathBuf::from(home);
    for segment in segments {
        path.push(segment);
    }
    path.push(file_name);
    Some(path)
}

/// Parses and validates a settings document. Any failure is returned as a
/// plain reason and callers must treat every group as off.
pub fn parse_settings(input: &str) -> Result<Settings, String> {
    let settings: Settings =
        toml::from_str(input).map_err(|err| format!("settings file is invalid: {err}"))?;
    validate_settings(&settings)?;
    Ok(settings)
}

/// Reads and parses `path` fail-closed. A missing, unreadable, unparseable,
/// unknown-key, wrong-type, or semantically invalid file closes everything.
pub fn load_settings(path: &Path) -> SettingsState {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return SettingsState::closed(format!(
                "settings file not found at {}; all groups are off",
                path.display()
            ));
        }
        Err(err) => {
            return SettingsState::closed(format!(
                "settings file could not be read: {err}; all groups are off"
            ));
        }
    };

    match parse_settings(&raw) {
        Ok(settings) => SettingsState {
            settings,
            valid: true,
            reason: None,
        },
        Err(reason) => SettingsState::closed(format!("{reason}; all groups are off")),
    }
}

/// Semantic validation beyond serde's structural checks. Any failure makes the
/// entire file fail closed, matching the "one file, all groups off" rule.
pub fn validate_settings(settings: &Settings) -> Result<(), String> {
    if settings.limits.concurrency == 0 {
        return Err("settings file is invalid: limits.concurrency must be at least 1".to_string());
    }
    if settings.run.timeout_min == 0 {
        return Err("settings file is invalid: run.timeout_min must be at least 1".to_string());
    }
    if settings.agents.timeout_min == 0 {
        return Err("settings file is invalid: agents.timeout_min must be at least 1".to_string());
    }

    for app in settings
        .screen
        .apps_allow
        .iter()
        .chain(settings.screen.apps_deny.iter())
    {
        if app.trim().is_empty() || app.contains('\0') {
            return Err(
                "settings file is invalid: screen app entries must be non-empty strings"
                    .to_string(),
            );
        }
    }

    let mut aliases = BTreeSet::new();
    for (index, folder) in settings.folders.iter().enumerate() {
        validate_folder_entry(index, folder, &mut aliases)?;
    }

    for command in &settings.run.allow {
        validate_command_name(command).map_err(|reason| {
            format!("settings file is invalid: run.allow entry {command:?} is not a plain command name ({reason})")
        })?;
    }

    Ok(())
}

fn validate_folder_entry(
    index: usize,
    folder: &FolderSettings,
    aliases: &mut BTreeSet<String>,
) -> Result<(), String> {
    if folder.alias.is_empty()
        || folder.alias.trim() != folder.alias
        || folder.alias.contains(':')
        || folder.alias.contains('/')
        || folder.alias.contains('\\')
        || folder
            .alias
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(format!(
            "settings file is invalid: folders[{index}].alias must be a plain non-empty name"
        ));
    }
    if !aliases.insert(folder.alias.clone()) {
        return Err(format!(
            "settings file is invalid: duplicate folder alias {:?}",
            folder.alias
        ));
    }
    if folder.path.trim().is_empty() || folder.path.contains('\0') {
        return Err(format!(
            "settings file is invalid: folders[{index}].path must be a non-empty path"
        ));
    }
    let path = Path::new(&folder.path);
    let tilde_relative =
        folder.path == "~" || folder.path.starts_with("~/") || folder.path.starts_with("~\\");
    if !tilde_relative && !path.is_absolute() {
        return Err(format!(
            "settings file is invalid: folders[{index}].path must be absolute or start with ~/"
        ));
    }
    Ok(())
}

/// Shell/path characters that must never appear in a command name. Arguments
/// are separate argv elements and are never interpreted by a shell.
pub fn is_shell_metachar(ch: char) -> bool {
    matches!(
        ch,
        ';' | '&'
            | '|'
            | '$'
            | '`'
            | '<'
            | '>'
            | '('
            | ')'
            | '{'
            | '}'
            | '['
            | ']'
            | '*'
            | '?'
            | '!'
            | '\''
            | '"'
            | '#'
            | '~'
            | '%'
            | '\0'
            | '\n'
            | '\r'
    )
}

/// Shell control characters rejected in `run_exec` argv elements. Arguments
/// are already passed as separate argv entries without a shell; rejecting
/// these as well keeps the malicious-caller gate fail-closed.
pub fn contains_shell_control(value: &str) -> bool {
    value.chars().any(|ch| {
        matches!(
            ch,
            ';' | '&' | '|' | '$' | '`' | '<' | '>' | '(' | ')' | '{' | '}' | '\n' | '\r' | '\0'
        )
    })
}

/// A command name in `run.allow` (and the `cmd` argument) must be a plain
/// executable name, never a path or a shell fragment.
pub fn validate_command_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("command name is empty".to_string());
    }
    if name.trim() != name || name.chars().any(char::is_whitespace) {
        return Err("command name contains whitespace".to_string());
    }
    if name.contains('/') || name.contains('\\') {
        return Err("command name must not contain path separators".to_string());
    }
    if name.chars().any(char::is_control) || name.chars().any(is_shell_metachar) {
        return Err("command name contains shell metacharacters".to_string());
    }
    Ok(())
}

/// Error returned by the local settings writer.
#[derive(Debug)]
pub enum SettingsWriteError {
    Invalid(String),
    Serialize(String),
    Io(io::Error),
}

impl fmt::Display for SettingsWriteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(reason) => write!(f, "refusing to write invalid settings: {reason}"),
            Self::Serialize(reason) => write!(f, "could not serialize settings: {reason}"),
            Self::Io(err) => write!(f, "could not write settings: {err}"),
        }
    }
}

impl std::error::Error for SettingsWriteError {}

impl From<io::Error> for SettingsWriteError {
    fn from(value: io::Error) -> Self {
        Self::Io(value)
    }
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Atomically replaces `path` with `settings`, creating the file with mode
/// `0600` on Unix.
///
/// This is the tray UI's writer (#18). No Hub frame or `LocalPolicy` method
/// calls it; the permission engine only ever reads.
pub fn write_settings_atomic(path: &Path, settings: &Settings) -> Result<(), SettingsWriteError> {
    validate_settings(settings).map_err(SettingsWriteError::Invalid)?;
    let serialized = toml::to_string_pretty(settings)
        .map_err(|err| SettingsWriteError::Serialize(err.to_string()))?;

    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| {
            SettingsWriteError::Invalid("settings path has no parent directory".to_string())
        })?;
    fs::create_dir_all(parent)?;

    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| SettingsWriteError::Invalid("settings path has no file name".to_string()))?;
    let nonce = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!(".{file_name}.tmp-{}-{nonce}", std::process::id());
    let temp_path = parent.join(temp_name);

    let write_result = (|| -> Result<(), SettingsWriteError> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp_path)?;
        file.write_all(serialized.as_bytes())?;
        file.flush()?;
        file.sync_all()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        drop(file);
        fs::rename(&temp_path, path)?;
        #[cfg(unix)]
        {
            if let Ok(dir) = fs::File::open(parent) {
                let _ = dir.sync_all();
            }
        }
        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    write_result
}
