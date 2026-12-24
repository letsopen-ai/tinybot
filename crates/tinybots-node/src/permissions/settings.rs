//! Local `settings.toml` schema, fail-closed loader, one-time old-format
//! migration, and the safe writer used only by the local settings window
//! (design v7 §5.2, §9.1; v1-local-permissions 19 December 2026).
//!
//! The loader is intentionally cache-free: every call re-reads the file from
//! disk. A missing, unreadable, unparseable or semantically invalid file
//! closes every group. There is no path from a Hub frame to the writer in this
//! module; the writer exists only for the local settings window.

use std::collections::BTreeSet;
use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

pub const DEFAULT_CONCURRENCY: usize = 1;
pub const DEFAULT_RUN_TIMEOUT_MIN: u32 = 10;
pub const DEFAULT_AGENT_TIMEOUT_MIN: u32 = 30;

const SETTINGS_FILE_NAME: &str = "settings.toml";
/// Current and pre-rebrand per-user data folder names.
const APP_DIR: &str = "tinybots";
const LEGACY_APP_DIR: &str = "tinyBot";

/// Credential folders that start on the visible deny list. The user can
/// remove any of them in the settings window; only tinybots' own data folder
/// is a fixed rule outside this list. Each platform gets the credential
/// locations that exist there, so every default entry is a valid absolute or
/// `~/` path on that platform.
#[cfg(target_os = "macos")]
pub const DEFAULT_FILES_DENY: &[&str] = &[
    "~/.ssh",
    "~/.codex",
    "~/.claude",
    "~/.claude.json",
    "~/.gemini/antigravity",
    "~/.config/opencode",
    "~/.local/share/opencode",
    "~/.pi/agent",
    "~/.aws",
    "~/.gnupg",
    "~/.kube",
    "~/.docker",
    "~/.config/gh",
    "~/.config/gcloud",
    "~/.config/op",
    "~/Library/Keychains",
    "~/Library/Application Support/1Password",
    "/Library/Keychains",
    "/etc/ssh",
];

#[cfg(windows)]
pub const DEFAULT_FILES_DENY: &[&str] = &[
    "~/.ssh",
    "~/.codex",
    "~/.claude",
    "~/.claude.json",
    "~/.gemini/antigravity",
    "~/.config/opencode",
    "~/.pi/agent",
    "~/.aws",
    "~/.azure",
    "~/.kube",
    "~/.docker",
    "~/AppData/Roaming/GitHub CLI",
    "~/AppData/Roaming/gcloud",
    "~/AppData/Roaming/gnupg",
    "~/AppData/Local/1Password",
    "~/AppData/Roaming/1Password",
    "~/AppData/Local/Microsoft/Vault",
    "~/AppData/Roaming/Microsoft/Credentials",
];

#[cfg(all(unix, not(target_os = "macos")))]
pub const DEFAULT_FILES_DENY: &[&str] = &[
    "~/.ssh",
    "~/.codex",
    "~/.claude",
    "~/.claude.json",
    "~/.gemini/antigravity",
    "~/.config/opencode",
    "~/.local/share/opencode",
    "~/.pi/agent",
    "~/.aws",
    "~/.gnupg",
    "~/.kube",
    "~/.docker",
    "~/.config/gh",
    "~/.config/gcloud",
    "~/.config/op",
    "~/.local/share/keyrings",
    "/etc/ssh",
];

#[cfg(not(any(unix, windows)))]
pub const DEFAULT_FILES_DENY: &[&str] = &["~/.ssh", "~/.aws"];

/// Top-level `settings.toml`. Unknown keys and wrong types are rejected by
/// serde so the fail-closed loader can close every group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Settings {
    pub limits: LimitsSettings,
    pub screen: ScreenSettings,
    pub files: FilesSettings,
    pub commands: CommandsSettings,
    pub agents: AgentsSettings,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            limits: LimitsSettings::default(),
            screen: ScreenSettings::default(),
            files: FilesSettings::default(),
            commands: CommandsSettings::default(),
            agents: AgentsSettings::default(),
        }
    }
}

impl Settings {
    /// Safe baseline when a settings file is missing, unreadable or invalid:
    /// every group is off.
    pub fn all_off() -> Self {
        Self {
            limits: LimitsSettings::default(),
            screen: ScreenSettings { enabled: false },
            files: FilesSettings {
                enabled: false,
                deny: Vec::new(),
            },
            commands: CommandsSettings {
                enabled: false,
                deny: Vec::new(),
                timeout_min: DEFAULT_RUN_TIMEOUT_MIN,
            },
            agents: AgentsSettings::default(),
        }
    }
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

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct ScreenSettings {
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct FilesSettings {
    pub enabled: bool,
    pub deny: Vec<String>,
}

impl Default for FilesSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            deny: DEFAULT_FILES_DENY
                .iter()
                .map(|path| (*path).to_string())
                .collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct CommandsSettings {
    pub enabled: bool,
    pub deny: Vec<String>,
    pub timeout_min: u32,
}

impl Default for CommandsSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            deny: Vec::new(),
            timeout_min: DEFAULT_RUN_TIMEOUT_MIN,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct AgentsSettings {
    pub codex: bool,
    pub claude: bool,
    pub antigravity: bool,
    pub opencode: bool,
    pub pi: bool,
    pub timeout_min: u32,
}

impl Default for AgentsSettings {
    fn default() -> Self {
        Self {
            codex: false,
            claude: false,
            antigravity: false,
            opencode: false,
            pi: false,
            timeout_min: DEFAULT_AGENT_TIMEOUT_MIN,
        }
    }
}

/// Plain-language status for the settings window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsStatus {
    pub valid: bool,
    pub reason: Option<String>,
}

/// Result of a fail-closed settings read. `settings` is always safe to use:
/// either the parsed file or `Settings::all_off()`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsState {
    pub settings: Settings,
    pub valid: bool,
    pub reason: Option<String>,
}

impl SettingsState {
    pub fn closed(reason: impl Into<String>) -> Self {
        Self {
            settings: Settings::all_off(),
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

/// Full load result, including a one-time notice when an old-format file was
/// backed up and converted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsLoad {
    pub state: SettingsState,
    pub notice: Option<String>,
}

/// Returns the standard per-OS config path for `settings.toml`.
///
/// This does not create or read anything; tests and the window can inject a
/// different path through `EngineOptions::settings_path`.
pub fn default_settings_path() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let current = path_from_home(
            &["Library", "Application Support", APP_DIR],
            SETTINGS_FILE_NAME,
        )?;
        let legacy = path_from_home(
            &["Library", "Application Support", LEGACY_APP_DIR],
            SETTINGS_FILE_NAME,
        )?;
        Some(prefer_existing_settings(current, legacy))
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let base = PathBuf::from(appdata);
            return Some(prefer_existing_settings(
                base.join(APP_DIR).join(SETTINGS_FILE_NAME),
                base.join(LEGACY_APP_DIR).join(SETTINGS_FILE_NAME),
            ));
        }
        let current = path_from_home(&["AppData", "Roaming", APP_DIR], SETTINGS_FILE_NAME)?;
        let legacy = path_from_home(&["AppData", "Roaming", LEGACY_APP_DIR], SETTINGS_FILE_NAME)?;
        Some(prefer_existing_settings(current, legacy))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let base = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|xdg| !xdg.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .filter(|value| !value.is_empty())
                    .map(|home| PathBuf::from(home).join(".config"))
            })?;
        Some(prefer_existing_settings(
            base.join(APP_DIR).join(SETTINGS_FILE_NAME),
            base.join(LEGACY_APP_DIR).join(SETTINGS_FILE_NAME),
        ))
    }
}

/// Keeps an upgraded installation in its existing pre-rebrand data folder in
/// place, so settings, audit log, pause marker and key fallback stay together.
/// Nothing is moved or copied; a new installation always uses `APP_DIR`.
fn prefer_existing_settings(current: PathBuf, legacy: PathBuf) -> PathBuf {
    if data_dir_has_files(&current) {
        current
    } else if data_dir_has_files(&legacy) {
        legacy
    } else {
        current
    }
}

/// Any of these files means the folder belongs to an existing installation.
/// Checking more than `settings.toml` keeps a paired computer paired when the
/// owner deleted only the settings file before upgrading.
fn data_dir_has_files(settings_path: &Path) -> bool {
    if settings_path.is_file() {
        return true;
    }
    let Some(dir) = settings_path.parent() else {
        return false;
    };
    [
        "credentials.json",
        "node.key",
        "audit.jsonl",
        "provider-errors.jsonl",
        "paused",
    ]
    .iter()
    .any(|name| dir.join(name).exists())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn path_from_home(segments: &[&str], file_name: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    let mut path = PathBuf::from(home);
    for segment in segments {
        path.push(segment);
    }
    path.push(file_name);
    Some(path)
}

/// Parses and validates a new-format settings document. Any failure is
/// returned as a plain reason and callers must treat every group as off.
pub fn parse_settings(input: &str) -> Result<Settings, String> {
    let settings: Settings =
        toml::from_str(input).map_err(|err| format!("settings file is invalid: {err}"))?;
    validate_settings(&settings)?;
    Ok(settings)
}

enum Classified {
    New(Result<Settings, String>),
    Legacy(Result<Settings, String>),
}

fn classify_settings(raw: &str) -> Classified {
    let parsed: Result<toml::Value, toml::de::Error> = toml::from_str(raw);
    match parsed {
        Ok(toml::Value::Table(table))
            if table.contains_key("folders") || table.contains_key("run") =>
        {
            Classified::Legacy(parse_legacy_settings(raw))
        }
        _ => Classified::New(parse_settings(raw)),
    }
}

/// The old v1 schema, parsed only to convert it once.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, default)]
struct LegacySettings {
    limits: LimitsSettings,
    screen: ScreenSettings,
    folders: Vec<LegacyFolder>,
    run: LegacyRun,
    agents: AgentsSettings,
}

impl Default for LegacySettings {
    fn default() -> Self {
        Self {
            limits: LimitsSettings::default(),
            screen: ScreenSettings::default(),
            folders: Vec::new(),
            run: LegacyRun::default(),
            agents: AgentsSettings::default(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyFolder {
    #[allow(dead_code)]
    alias: String,
    #[allow(dead_code)]
    path: String,
    #[allow(dead_code)]
    mode: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, default)]
struct LegacyRun {
    #[allow(dead_code)]
    enabled: bool,
    #[allow(dead_code)]
    allow: Vec<String>,
    timeout_min: u32,
}

impl Default for LegacyRun {
    fn default() -> Self {
        Self {
            enabled: false,
            allow: Vec::new(),
            timeout_min: DEFAULT_RUN_TIMEOUT_MIN,
        }
    }
}

fn parse_legacy_settings(raw: &str) -> Result<Settings, String> {
    let legacy: LegacySettings =
        toml::from_str(raw).map_err(|err| format!("settings file is invalid: {err}"))?;
    if legacy.limits.concurrency == 0 {
        return Err("settings file is invalid: limits.concurrency must be at least 1".to_string());
    }
    if legacy.run.timeout_min == 0 {
        return Err("settings file is invalid: run.timeout_min must be at least 1".to_string());
    }
    if legacy.agents.timeout_min == 0 {
        return Err("settings file is invalid: agents.timeout_min must be at least 1".to_string());
    }
    Ok(Settings {
        limits: legacy.limits,
        screen: legacy.screen,
        files: FilesSettings::default(),
        commands: CommandsSettings {
            enabled: true,
            deny: Vec::new(),
            timeout_min: legacy.run.timeout_min,
        },
        agents: legacy.agents,
    })
}

/// Reads and parses `path` fail-closed, migrating an old-format file once.
/// A missing, unreadable, unparseable, unknown-key, wrong-type, or
/// semantically invalid file closes everything.
pub fn load_settings_full(path: &Path) -> SettingsLoad {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return SettingsLoad {
                state: SettingsState::closed("settings file not found; all groups are off"),
                notice: None,
            };
        }
        Err(err) => {
            return SettingsLoad {
                state: SettingsState::closed(format!(
                    "settings file could not be read: {err}; all groups are off"
                )),
                notice: None,
            };
        }
    };

    match classify_settings(&raw) {
        Classified::New(Ok(settings)) => SettingsLoad {
            state: SettingsState {
                settings,
                valid: true,
                reason: None,
            },
            notice: None,
        },
        Classified::New(Err(reason)) | Classified::Legacy(Err(reason)) => SettingsLoad {
            state: SettingsState::closed(format!("{reason}; all groups are off")),
            notice: None,
        },
        Classified::Legacy(Ok(_)) => migrate_legacy_locked(path),
    }
}

static MIGRATION_LOCK: Mutex<()> = Mutex::new(());

fn migrate_legacy_locked(path: &Path) -> SettingsLoad {
    let _guard = match MIGRATION_LOCK.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return SettingsLoad {
                state: SettingsState::closed("settings file not found; all groups are off"),
                notice: None,
            };
        }
        Err(err) => {
            return SettingsLoad {
                state: SettingsState::closed(format!(
                    "settings file could not be read: {err}; all groups are off"
                )),
                notice: None,
            };
        }
    };
    match classify_settings(&raw) {
        Classified::New(Ok(settings)) => SettingsLoad {
            state: SettingsState {
                settings,
                valid: true,
                reason: None,
            },
            notice: None,
        },
        Classified::New(Err(reason)) | Classified::Legacy(Err(reason)) => SettingsLoad {
            state: SettingsState::closed(format!("{reason}; all groups are off")),
            notice: None,
        },
        Classified::Legacy(Ok(converted)) => {
            let backup_name = match write_backup(path, raw.as_bytes()) {
                Ok(name) => name,
                Err(reason) => {
                    return SettingsLoad {
                        state: SettingsState::closed(format!(
                            "could not back up old settings.toml: {reason}; all groups are off"
                        )),
                        notice: None,
                    };
                }
            };
            if let Err(err) = write_settings_atomic(path, &converted) {
                return SettingsLoad {
                    state: SettingsState::closed(format!(
                        "could not convert old settings.toml: {err}; all groups are off"
                    )),
                    notice: None,
                };
            }
            let notice = format!(
                "Bots can now use all files and commands on this computer except the ones listed below. Your old folder and command lists no longer apply. A copy was saved as {backup_name}."
            );
            SettingsLoad {
                state: SettingsState {
                    settings: converted,
                    valid: true,
                    reason: None,
                },
                notice: Some(notice),
            }
        }
    }
}

fn write_backup(path: &Path, bytes: &[u8]) -> Result<String, String> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "settings path has no file name".to_string())?;
    for suffix in 1..1000 {
        let candidate_name = if suffix == 1 {
            format!("{file_name}.v1.bak")
        } else {
            format!("{file_name}.v1-{suffix}.bak")
        };
        let candidate = parent.join(&candidate_name);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&candidate) {
            Ok(mut file) => {
                file.write_all(bytes)
                    .and_then(|_| file.flush())
                    .and_then(|_| file.sync_all())
                    .map_err(|err| err.to_string())?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
                }
                return Ok(candidate_name);
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err.to_string()),
        }
    }
    Err("too many existing backup files".to_string())
}

/// Reads and parses `path` fail-closed (migrating an old file if needed).
pub fn load_settings(path: &Path) -> SettingsState {
    load_settings_full(path).state
}

/// Fresh-install startup: writes the default `settings.toml` when it does not
/// exist yet, or converts an old-format file once. Returns the one-time
/// conversion notice when a file was migrated.
pub fn ensure_settings_at_startup(path: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(load_settings_full(path).notice),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            write_settings_atomic(path, &Settings::default()).map_err(|err| err.to_string())?;
            Ok(None)
        }
        Err(_) => Ok(None),
    }
}

/// Semantic validation beyond serde's structural checks. Any failure makes the
/// entire file fail closed, matching the "one file, all groups off" rule.
pub fn validate_settings(settings: &Settings) -> Result<(), String> {
    if settings.limits.concurrency == 0 {
        return Err("settings file is invalid: limits.concurrency must be at least 1".to_string());
    }
    if settings.commands.timeout_min == 0 {
        return Err(
            "settings file is invalid: commands.timeout_min must be at least 1".to_string(),
        );
    }
    if settings.agents.timeout_min == 0 {
        return Err("settings file is invalid: agents.timeout_min must be at least 1".to_string());
    }

    for (index, folder) in settings.files.deny.iter().enumerate() {
        validate_denied_folder_path(folder)
            .map_err(|reason| format!("settings file is invalid: files.deny[{index}] {reason}"))?;
    }
    let mut seen_folders = BTreeSet::new();
    for folder in &settings.files.deny {
        if !seen_folders.insert(folder.as_str()) {
            return Err(format!(
                "settings file is invalid: duplicate denied folder {folder:?}"
            ));
        }
    }

    let mut seen_commands = BTreeSet::new();
    for command in &settings.commands.deny {
        validate_denied_command_entry(command).map_err(|reason| {
            format!("settings file is invalid: commands.deny entry {command:?} {reason}")
        })?;
        if !seen_commands.insert(command.as_str()) {
            return Err(format!(
                "settings file is invalid: duplicate denied command {command:?}"
            ));
        }
    }

    Ok(())
}

pub fn validate_denied_folder_path(path: &str) -> Result<(), String> {
    if path.is_empty() || path.trim() != path {
        return Err("must be a non-empty path without outer whitespace".to_string());
    }
    if path.contains('\0') || path.chars().any(char::is_control) {
        return Err("must not contain control characters".to_string());
    }
    let tilde = path == "~" || path.starts_with("~/") || path.starts_with("~\\");
    if !tilde && !Path::new(path).is_absolute() {
        return Err("must be an absolute path or start with ~/".to_string());
    }
    Ok(())
}

pub fn validate_denied_command_entry(entry: &str) -> Result<(), String> {
    if entry.is_empty() || entry.trim() != entry {
        return Err("must be a non-empty name without outer whitespace".to_string());
    }
    let path_like = entry == "~"
        || entry.starts_with("~/")
        || entry.starts_with("~\\")
        || Path::new(entry).is_absolute();
    if path_like {
        validate_denied_folder_path(entry)
    } else {
        validate_command_name(entry)
    }
}

/// Shell/path characters that must never appear in a plain command name.
/// Arguments are separate argv elements and are never interpreted by a shell.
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

/// A plain command name (not a path) must not contain whitespace, path
/// separators or shell metacharacters.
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
/// This is the settings window's writer. No Hub frame or `LocalPolicy` method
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_upgraded_install_keeps_using_its_existing_settings_folder() {
        let dir = tempfile::tempdir().expect("tempdir");
        let current = dir.path().join("tinybots").join("settings.toml");
        let legacy = dir.path().join("tinyBot").join("settings.toml");
        fs::create_dir_all(legacy.parent().expect("parent")).expect("dir");
        fs::write(&legacy, "legacy").expect("legacy settings");

        assert_eq!(
            prefer_existing_settings(current.clone(), legacy.clone()),
            legacy.clone(),
            "existing settings keep the old folder in place"
        );
        fs::create_dir_all(current.parent().expect("parent")).expect("dir");
        fs::write(&current, "current").expect("current settings");
        assert_eq!(
            prefer_existing_settings(current.clone(), legacy),
            current,
            "a current settings file always wins"
        );
    }

    #[test]
    fn a_fresh_install_uses_the_new_settings_folder() {
        let dir = tempfile::tempdir().expect("tempdir");
        let current = dir.path().join("tinybots").join("settings.toml");
        let legacy = dir.path().join("tinyBot").join("settings.toml");
        assert_eq!(prefer_existing_settings(current.clone(), legacy), current);
    }

    #[test]
    fn legacy_credentials_or_key_fallback_also_keep_the_old_folder() {
        for name in ["credentials.json", "node.key"] {
            let dir = tempfile::tempdir().expect("tempdir");
            let current = dir.path().join("tinybots").join("settings.toml");
            let legacy = dir.path().join("tinyBot").join("settings.toml");
            fs::create_dir_all(legacy.parent().expect("parent")).expect("dir");
            fs::write(legacy.parent().expect("parent").join(name), "old").expect("legacy file");
            assert_eq!(
                prefer_existing_settings(current.clone(), legacy.clone()),
                legacy,
                "{name} in the old folder must keep the pairing"
            );
        }
    }
}
