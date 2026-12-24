//! `LocalPolicy` implementation backed by the live `settings.toml`, plus the
//! injected cua-driver tool/generation view (v7 §5.2, §6.3, §9.1).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

use serde_json::{Map, Value};
use tinybots_protocol::{ToolDescriptor, ToolKind};
use tokio::sync::watch;

use crate::policy::{Decision, LocalPolicy, ToolSnapshot};

use super::commands::{command_denied_reason, validate_command_argument, wrapper_denied_reason};
use super::cua::{CuaAvailability, CuaTool};
use super::folders::{
    PathGuard, authorize_file_path, authorize_working_directory, resolve_user_path,
};
use super::settings::{Settings, SettingsState, SettingsStatus, load_settings};
use super::tools::{
    AGENT_ANTIGRAVITY, AGENT_CLAUDE, AGENT_CODEX, AGENT_OPENCODE, AGENT_PI, FS_LIST, FS_READ,
    FS_WRITE, RUN_EXEC, build_snapshot,
};
use super::watcher::{SettingsWatcher, WatcherOptions};

pub(crate) fn default_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// Injectable configuration for the permission engine (paths and watcher
/// timing used by tests and by the desktop node).
#[derive(Debug, Clone)]
pub struct EngineOptions {
    pub settings_path: PathBuf,
    pub home_dir: Option<PathBuf>,
    pub cua: CuaAvailability,
    pub watcher: WatcherOptions,
    pub start_watcher: bool,
}

impl EngineOptions {
    pub fn new(settings_path: impl Into<PathBuf>) -> Self {
        Self {
            settings_path: settings_path.into(),
            home_dir: default_home_dir(),
            cua: CuaAvailability::default(),
            watcher: WatcherOptions::default(),
            start_watcher: true,
        }
    }

    pub fn with_home_dir(mut self, home_dir: Option<PathBuf>) -> Self {
        self.home_dir = home_dir;
        self
    }

    pub fn with_cua(mut self, generation: u64, tools: Vec<CuaTool>) -> Self {
        self.cua = CuaAvailability::new(generation, tools);
        self
    }

    pub fn with_watcher(mut self, watcher: WatcherOptions) -> Self {
        self.watcher = watcher;
        self.start_watcher = true;
        self
    }

    pub fn without_watcher(mut self) -> Self {
        self.start_watcher = false;
        self
    }
}

/// The desktop node's local permission authority.
pub struct PermissionEngine {
    settings_path: PathBuf,
    home_dir: Option<PathBuf>,
    cua: RwLock<CuaAvailability>,
    version_tx: watch::Sender<u64>,
    _watcher: Option<SettingsWatcher>,
}

/// Alias matching the task's "LocalPolicy implementation" wording.
pub type LocalPermissionEngine = PermissionEngine;

impl PermissionEngine {
    pub fn new(settings_path: impl Into<PathBuf>) -> Self {
        Self::with_options(EngineOptions::new(settings_path))
    }

    pub fn with_options(options: EngineOptions) -> Self {
        let (version_tx, _initial_receiver) = watch::channel(0u64);
        let watcher = if options.start_watcher {
            Some(SettingsWatcher::spawn(
                options.settings_path.clone(),
                version_tx.clone(),
                options.watcher,
            ))
        } else {
            None
        };
        Self {
            settings_path: options.settings_path,
            home_dir: options.home_dir,
            cua: RwLock::new(options.cua),
            version_tx,
            _watcher: watcher,
        }
    }

    pub fn settings_path(&self) -> &Path {
        &self.settings_path
    }

    pub fn home_dir(&self) -> Option<&Path> {
        self.home_dir.as_deref()
    }

    pub fn settings_state(&self) -> SettingsState {
        load_settings(&self.settings_path)
    }

    /// Plain-language status for the future tray UI.
    pub fn settings_status(&self) -> SettingsStatus {
        self.settings_state().status()
    }

    /// Injects the raw cua-driver tools and a new generation. Always bumps the
    /// subscription, even when the reported hash is unchanged (generation
    /// restart must trigger a fresh `status`, v7 §6.3).
    pub fn set_cua_tools(&self, generation: u64, tools: Vec<CuaTool>) {
        self.set_cua_availability(CuaAvailability::new(generation, tools));
    }

    pub fn set_cua_availability(&self, availability: CuaAvailability) {
        {
            let mut guard = match self.cua.write() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            *guard = availability;
        }
        self.bump_status();
    }

    /// Records a cua daemon generation restart while keeping the last tool
    /// definitions. Always bumps the subscription.
    pub fn restart_cua_generation(&self, generation: u64) {
        {
            let mut guard = match self.cua.write() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.generation = generation;
        }
        self.bump_status();
    }

    /// Called by the tray's "Reload" button after a hand edit; evaluation and
    /// snapshot still read the live file even if this is never called.
    pub fn reload_settings(&self) {
        self.bump_status();
    }

    fn bump_status(&self) {
        self.version_tx.send_modify(|version| {
            *version = version.wrapping_add(1);
        });
    }

    fn cua_state(&self) -> CuaAvailability {
        match self.cua.read() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    fn evaluate_call(
        &self,
        settings: &Settings,
        tool_name: &str,
        arguments: Option<&Map<String, Value>>,
    ) -> Decision {
        let empty = Map::new();
        let args = arguments.unwrap_or(&empty);

        match tool_name {
            FS_LIST => self.evaluate_fs_list(settings, args),
            FS_READ => self.evaluate_fs_read(settings, args),
            FS_WRITE => self.evaluate_fs_write(settings, args),
            RUN_EXEC => self.evaluate_run_exec(settings, args),
            AGENT_CODEX => self.evaluate_agent(settings, args, settings.agents.codex),
            AGENT_CLAUDE => self.evaluate_agent(settings, args, settings.agents.claude),
            AGENT_ANTIGRAVITY => self.evaluate_agent(settings, args, settings.agents.antigravity),
            AGENT_OPENCODE => self.evaluate_agent(settings, args, settings.agents.opencode),
            AGENT_PI => self.evaluate_agent(settings, args, settings.agents.pi),
            other => self.evaluate_cua_tool(settings, other, args),
        }
    }

    fn settings_dir(&self) -> Option<&Path> {
        self.settings_path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
    }

    fn evaluate_fs_list(&self, settings: &Settings, args: &Map<String, Value>) -> Decision {
        if !settings.files.enabled {
            return reject("Files are turned off on this computer");
        }
        if let Err(reason) = reject_unknown_keys(args, &["path"]) {
            return reject(reason);
        }
        let raw_path = match optional_string(args, "path") {
            Ok(Some(raw_path)) => raw_path,
            Ok(None) => "~",
            Err(reason) => return reject(reason),
        };
        match authorize_file_path(
            settings,
            self.home_dir.as_deref(),
            self.settings_dir(),
            raw_path,
            true,
            true,
        ) {
            Ok(_) => Decision::Allow,
            Err(reason) => reject(reason),
        }
    }

    fn evaluate_fs_read(&self, settings: &Settings, args: &Map<String, Value>) -> Decision {
        if !settings.files.enabled {
            return reject("Files are turned off on this computer");
        }
        if let Err(reason) = reject_unknown_keys(args, &["path"]) {
            return reject(reason);
        }
        let raw_path = match required_string(args, "path") {
            Ok(path) => path,
            Err(reason) => return reject(reason),
        };
        match authorize_file_path(
            settings,
            self.home_dir.as_deref(),
            self.settings_dir(),
            raw_path,
            true,
            false,
        ) {
            Ok(_) => Decision::Allow,
            Err(reason) => reject(reason),
        }
    }

    fn evaluate_fs_write(&self, settings: &Settings, args: &Map<String, Value>) -> Decision {
        if !settings.files.enabled {
            return reject("Files are turned off on this computer");
        }
        if let Err(reason) = reject_unknown_keys(args, &["path", "content"]) {
            return reject(reason);
        }
        let raw_path = match required_string(args, "path") {
            Ok(path) => path,
            Err(reason) => return reject(reason),
        };
        if let Err(reason) = required_string(args, "content") {
            return reject(reason);
        }
        match authorize_file_path(
            settings,
            self.home_dir.as_deref(),
            self.settings_dir(),
            raw_path,
            false,
            false,
        ) {
            Ok(resolved) => {
                if fs::metadata(&resolved)
                    .map(|metadata| metadata.is_dir())
                    .unwrap_or(false)
                {
                    return reject(format!(
                        "path {raw_path} is a directory; fs_write requires a file"
                    ));
                }
                Decision::Allow
            }
            Err(reason) => reject(reason),
        }
    }

    fn evaluate_run_exec(&self, settings: &Settings, args: &Map<String, Value>) -> Decision {
        if !settings.commands.enabled {
            return reject("Commands are turned off on this computer");
        }
        if let Err(reason) = reject_unknown_keys(args, &["cmd", "args", "cwd"]) {
            return reject(reason);
        }
        let cmd = match required_string(args, "cmd") {
            Ok(cmd) => cmd,
            Err(reason) => return reject(reason),
        };
        if let Err(reason) = validate_command_argument(cmd) {
            return reject(format!("command '{cmd}' is not valid: {reason}"));
        }
        let argv = match optional_string_array(args, "args") {
            Ok(argv) => argv,
            Err(reason) => return reject(reason),
        };
        for argument in &argv {
            if argument.contains('\0') {
                return reject("argument contains a NUL byte");
            }
        }
        let resolved_target = if super::folders::looks_like_path(cmd) {
            resolve_user_path(cmd, self.home_dir.as_deref()).ok()
        } else {
            None
        };
        if let Some(reason) = command_denied_reason(
            settings,
            self.home_dir.as_deref(),
            cmd,
            resolved_target.as_deref(),
        ) {
            return reject(reason);
        }
        let cwd = match optional_string(args, "cwd") {
            Ok(Some(cwd)) => cwd,
            Ok(None) => "~",
            Err(reason) => return reject(reason),
        };
        let resolved_cwd =
            match authorize_working_directory(settings, self.home_dir.as_deref(), cwd) {
                Ok(resolved) => resolved,
                Err(reason) => return reject(reason),
            };
        let guard = PathGuard::new(settings, self.home_dir.as_deref(), self.settings_dir());
        for argument in &argv {
            if let Err(reason) =
                guard.check_argument_path(self.home_dir.as_deref(), &resolved_cwd, argument)
            {
                return reject(reason);
            }
        }
        if let Some(reason) = wrapper_denied_reason(
            settings,
            &guard,
            self.home_dir.as_deref(),
            &resolved_cwd,
            cmd,
            resolved_target.as_deref(),
            &argv,
        ) {
            return reject(reason);
        }
        Decision::Allow
    }

    fn evaluate_agent(
        &self,
        settings: &Settings,
        args: &Map<String, Value>,
        enabled: bool,
    ) -> Decision {
        if !enabled {
            return reject("local agent group is off for this CLI");
        }
        if let Err(reason) = reject_unknown_keys(args, &["task", "cwd"]) {
            return reject(reason);
        }
        let task = match required_string(args, "task") {
            Ok(task) => task,
            Err(reason) => return reject(reason),
        };
        if task.contains('\0') {
            return reject("argument 'task' contains a NUL byte");
        }
        let cwd = match required_string(args, "cwd") {
            Ok(cwd) => cwd,
            Err(reason) => return reject(reason),
        };
        match authorize_working_directory(settings, self.home_dir.as_deref(), cwd) {
            Ok(_) => Decision::Allow,
            Err(reason) => reject(reason),
        }
    }

    fn evaluate_cua_tool(
        &self,
        settings: &Settings,
        tool_name: &str,
        _args: &Map<String, Value>,
    ) -> Decision {
        if !settings.screen.enabled {
            return reject(format!(
                "screen group is off (tool '{tool_name}' is not open)"
            ));
        }
        let cua = self.cua_state();
        if !cua
            .tools
            .iter()
            .any(|tool| tool.name == tool_name && !tool.is_filtered_out())
        {
            return reject(format!("unknown or closed tool '{tool_name}'"));
        }
        Decision::Allow
    }
}

impl LocalPolicy for PermissionEngine {
    fn evaluate(&self, tool_name: &str, arguments: Option<&Map<String, Value>>) -> Decision {
        let state = load_settings(&self.settings_path);
        if !state.valid {
            let reason = state
                .reason
                .unwrap_or_else(|| "settings file is invalid".to_string());
            return reject(format!("local settings are closed: {reason}"));
        }
        self.evaluate_call(&state.settings, tool_name, arguments)
    }

    fn snapshot(&self) -> ToolSnapshot {
        let state = load_settings(&self.settings_path);
        let cua = self.cua_state();
        build_snapshot(&state.settings, &cua)
    }

    fn concurrency(&self) -> usize {
        let state = load_settings(&self.settings_path);
        state.settings.limits.concurrency.max(1)
    }

    fn subscribe(&self) -> watch::Receiver<u64> {
        self.version_tx.subscribe()
    }
}

fn reject(reason: impl Into<String>) -> Decision {
    Decision::Reject {
        reason: reason.into(),
    }
}

fn required_string<'a>(args: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    match args.get(key) {
        Some(Value::String(value)) => Ok(value),
        Some(_) => Err(format!("argument '{key}' must be a string")),
        None => Err(format!("missing required argument '{key}'")),
    }
}

fn optional_string<'a>(args: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value)),
        Some(_) => Err(format!("argument '{key}' must be a string")),
    }
}

fn optional_string_array(args: &Map<String, Value>, key: &str) -> Result<Vec<String>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => {
            let mut values = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    Value::String(value) => values.push(value.clone()),
                    _ => return Err(format!("argument '{key}' must be an array of strings")),
                }
            }
            Ok(values)
        }
        Some(_) => Err(format!("argument '{key}' must be an array of strings")),
    }
}

fn reject_unknown_keys(args: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    for key in args.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("unexpected argument '{key}'"));
        }
    }
    Ok(())
}

/// Convenience for the future network layer: a stable readonly lookup for
/// descriptors in a snapshot (unknown tools default to false).
pub fn descriptor_for<'a>(
    snapshot: &'a ToolSnapshot,
    tool_name: &str,
) -> Option<&'a ToolDescriptor> {
    snapshot
        .tools
        .iter()
        .find(|descriptor| descriptor.def.name == tool_name)
}

/// Convenience for tests/integration: whether a snapshot contains a tool of a
/// given kind.
pub fn snapshot_contains_kind(snapshot: &ToolSnapshot, kind: ToolKind) -> bool {
    snapshot.tools.iter().any(|tool| tool.kind == kind)
}
