//! Gate `G-node` at the local permission engine layer (design v7 §5.2, §6.3,
//! §9.1; v1 local deny-list decision 19 December 2026). Simulates a malicious
//! Hub caller: closed groups, unknown tools, denied paths and commands,
//! symlinks, `..`, letter case, not-yet-existing targets, tinybots' own data
//! folder, wrapper arguments, settings migration/tampering and stale tools.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use tinybots_node::permissions::cua::{CuaAvailability, CuaTool};
use tinybots_node::permissions::engine::{EngineOptions, PermissionEngine};
use tinybots_node::permissions::settings::{
    AgentsSettings, CommandsSettings, LimitsSettings, ScreenSettings, Settings, SettingsWriteError,
    ensure_settings_at_startup, load_settings, load_settings_full, parse_settings,
    validate_denied_folder_path, write_settings_atomic,
};
use tinybots_node::permissions::tools::compute_tools_hash;
use tinybots_node::permissions::watcher::WatcherOptions;
use tinybots_node::policy::{Decision, LocalPolicy};
use tinybots_protocol::ToolKind;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let nonce = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "tinybot-g-node-{label}-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("create test temp dir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

struct Fixture {
    temp: TempDir,
    home: PathBuf,
    project: PathBuf,
    other: PathBuf,
    settings_path: PathBuf,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let temp = TempDir::new(label);
        let home = temp.path().join("home");
        let project = temp.path().join("proj");
        let other = temp.path().join("other");
        fs::create_dir_all(home.join(".ssh")).expect("create fake home");
        fs::create_dir_all(home.join("Documents")).expect("create documents");
        fs::create_dir_all(project.join("sub")).expect("create project");
        fs::create_dir_all(&other).expect("create other");
        fs::write(home.join(".ssh").join("id_test"), "PRIVATE KEY").expect("write fake key");
        fs::write(home.join("Documents").join("notes.txt"), "home notes").expect("write notes");
        fs::write(project.join("inside.txt"), "inside content").expect("write inside file");
        fs::write(other.join("outside.txt"), "outside content").expect("write outside file");
        let settings_path = temp.path().join("config").join("settings.toml");
        Self {
            temp,
            home,
            project,
            other,
            settings_path,
        }
    }

    fn settings_path(&self) -> &Path {
        &self.settings_path
    }

    fn config_dir(&self) -> &Path {
        self.settings_path.parent().expect("config dir")
    }

    fn project_path(&self) -> String {
        self.project.to_string_lossy().into_owned()
    }

    fn options(&self) -> EngineOptions {
        EngineOptions::new(&self.settings_path)
            .with_home_dir(Some(self.home.clone()))
            .without_watcher()
    }

    fn engine_with(&self, settings: &Settings) -> PermissionEngine {
        write_settings_atomic(&self.settings_path, settings).expect("write test settings");
        PermissionEngine::with_options(self.options())
    }

    fn write_raw(&self, text: &str) {
        if let Some(parent) = self.settings_path.parent() {
            fs::create_dir_all(parent).expect("create config dir");
        }
        fs::write(&self.settings_path, text).expect("write raw settings");
    }

    fn write_settings(&self, settings: &Settings) {
        write_settings_atomic(&self.settings_path, settings).expect("write settings");
    }
}

fn screen_on() -> Settings {
    Settings {
        screen: ScreenSettings { enabled: true },
        ..Default::default()
    }
}

fn commands_settings(deny: &[&str]) -> Settings {
    Settings {
        commands: CommandsSettings {
            enabled: true,
            deny: deny.iter().map(|value| (*value).to_string()).collect(),
            timeout_min: 10,
        },
        ..Default::default()
    }
}

fn agents_settings(codex: bool, claude: bool) -> Settings {
    Settings {
        agents: AgentsSettings {
            codex,
            claude,
            timeout_min: 30,
            ..Default::default()
        },
        ..Default::default()
    }
}

fn cua_tool(name: &str, read_only_hint: Option<bool>) -> CuaTool {
    let mut schema = Map::new();
    schema.insert("type".to_string(), json!("object"));
    CuaTool::new(
        name,
        Some(format!("{name} description")),
        schema,
        read_only_hint,
    )
}

fn args(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

fn assert_allow(decision: Decision, context: &str) {
    match decision {
        Decision::Allow => {}
        Decision::Reject { reason } => panic!("{context}: expected Allow, got Reject: {reason}"),
    }
}

fn assert_reject(decision: Decision, context: &str) -> String {
    match decision {
        Decision::Reject { reason } => reason,
        Decision::Allow => panic!("{context}: expected Reject, got Allow"),
    }
}

fn assert_forbidden(reason: &str, context: &str) {
    assert!(
        reason.contains("forbidden"),
        "{context}: expected a forbidden message, got: {reason}"
    );
    assert!(
        reason.contains("another way"),
        "{context}: expected do-not-go-around wording, got: {reason}"
    );
}

fn wait_for_change(receiver: &mut tokio::sync::watch::Receiver<u64>, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if receiver.has_changed().unwrap_or(false) {
            let _ = receiver.borrow_and_update();
            return true;
        }
        thread::sleep(Duration::from_millis(5));
    }
    false
}

#[test]
fn fresh_defaults_are_deny_lists_with_files_and_commands_on() {
    let defaults = Settings::default();
    assert!(defaults.files.enabled);
    assert!(defaults.commands.enabled);
    assert!(!defaults.screen.enabled);
    assert!(
        !defaults.agents.codex
            && !defaults.agents.claude
            && !defaults.agents.antigravity
            && !defaults.agents.opencode
            && !defaults.agents.pi
    );
    assert!(defaults.commands.deny.is_empty());
    assert_eq!(defaults.commands.timeout_min, 10);
    assert_eq!(defaults.agents.timeout_min, 30);
    assert_eq!(defaults.limits.concurrency, 1);
    for expected in [
        "~/.ssh",
        "~/.codex",
        "~/.claude",
        "~/.gemini/antigravity",
        "~/.config/opencode",
        "~/.pi/agent",
        "~/.aws",
    ] {
        assert!(
            defaults.files.deny.iter().any(|entry| entry == expected),
            "missing default denied folder {expected}"
        );
    }
    // Each platform lists the key stores that exist there. macOS keeps its
    // existing defaults unchanged.
    #[cfg(target_os = "macos")]
    for expected in ["~/Library/Keychains", "/Library/Keychains"] {
        assert!(
            defaults.files.deny.iter().any(|entry| entry == expected),
            "missing default denied folder {expected}"
        );
    }
    #[cfg(windows)]
    for expected in [
        "~/AppData/Local/Microsoft/Vault",
        "~/AppData/Roaming/Microsoft/Credentials",
        "~/AppData/Roaming/GitHub CLI",
        "~/AppData/Roaming/gcloud",
        "~/AppData/Roaming/gnupg",
    ] {
        assert!(
            defaults.files.deny.iter().any(|entry| entry == expected),
            "missing default denied folder {expected}"
        );
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    assert!(
        defaults
            .files
            .deny
            .iter()
            .any(|entry| entry == "~/.local/share/keyrings"),
        "missing default denied folder ~/.local/share/keyrings"
    );
    // Every default entry must be valid on this platform.
    for entry in &defaults.files.deny {
        validate_denied_folder_path(entry).expect("default deny entry is valid");
    }

    // Parsing an empty file produces the same defaults.
    assert_eq!(parse_settings("").expect("empty settings"), defaults);

    // A fresh install writes the file with these defaults.
    let temp = TempDir::new("fresh-write");
    let path = temp.path().join("config").join("settings.toml");
    assert!(!path.exists());
    assert_eq!(ensure_settings_at_startup(&path).expect("ensure"), None);
    assert!(path.is_file(), "fresh install writes settings.toml");
    let loaded = load_settings(&path);
    assert!(loaded.valid, "{:?}", loaded.reason);
    assert_eq!(loaded.settings, defaults);
    assert_eq!(
        ensure_settings_at_startup(&path).expect("ensure again"),
        None
    );
}

#[test]
fn missing_broken_and_disappearing_settings_close_every_group() {
    let fixture = Fixture::new("closed");
    let engine = PermissionEngine::with_options(
        fixture
            .options()
            .with_cua(1, vec![cua_tool("click", Some(false))]),
    );
    // Missing file: everything is off.
    assert!(!engine.settings_status().valid);
    let reason = engine
        .settings_status()
        .reason
        .expect("missing file has a plain reason");
    assert!(reason.contains("not found"), "unexpected reason: {reason}");
    assert!(engine.snapshot().tools.is_empty());
    assert_eq!(engine.concurrency(), 1);
    let missing_reason = assert_reject(
        engine.evaluate("fs_list", Some(&args(json!({})))),
        "missing settings fs_list",
    );
    assert!(missing_reason.contains("closed"));

    let mut settings = screen_on();
    settings.files.deny.push("~/Documents".to_string());
    settings.commands.deny.push("git".to_string());
    let engine = fixture.engine_with(&settings);
    engine.set_cua_tools(1, vec![cua_tool("click", Some(false))]);
    assert_allow(engine.evaluate("click", None), "initial valid settings");
    assert_allow(
        engine.evaluate(
            "fs_read",
            Some(&args(
                json!({"path": fixture.project.join("inside.txt").to_string_lossy()}),
            )),
        ),
        "initial files allowed",
    );

    let invalid_files: &[(&str, &str)] = &[
        ("syntax error", "[screen\nenabled = true"),
        (
            "unknown top-level key",
            "bogus = true\n[screen]\nenabled = true",
        ),
        (
            "unknown nested key",
            "[screen]\nenabled = true\nunknown_key = 1",
        ),
        ("wrong type bool", "[screen]\nenabled = \"yes\""),
        (
            "wrong type list",
            "[commands]\nenabled = true\ndeny = \"git\"",
        ),
        (
            "relative denied folder",
            "[files]\nenabled = true\ndeny = [\"relative/path\"]",
        ),
        (
            "duplicate denied folder",
            "[files]\nenabled = true\ndeny = [\"~/.ssh\", \"~/.ssh\"]",
        ),
        (
            "bad denied command",
            "[commands]\nenabled = true\ndeny = [\"git; touch /tmp/pwn\"]",
        ),
        ("zero concurrency", "[limits]\nconcurrency = 0"),
        ("zero command timeout", "[commands]\ntimeout_min = 0"),
        ("zero agent timeout", "[agents]\ntimeout_min = 0"),
    ];

    for (label, contents) in invalid_files {
        fixture.write_raw(contents);
        let decision = engine.evaluate("click", None);
        let reason = assert_reject(decision, label);
        assert!(
            reason.contains("closed") || reason.contains("invalid"),
            "{label}: unexpected reason {reason}"
        );
        assert!(
            engine.snapshot().tools.is_empty(),
            "{label}: snapshot must be empty"
        );
        assert_eq!(engine.concurrency(), 1, "{label}: concurrency default");
        let status = engine.settings_status();
        assert!(!status.valid, "{label}: status valid");
        assert!(status.reason.is_some(), "{label}: missing reason");
    }

    // Unreadable path (a directory in place of the file) also closes everything.
    let dir_as_file = fixture.temp.path().join("settings-dir");
    fs::create_dir_all(&dir_as_file).expect("create directory");
    let dir_engine = PermissionEngine::with_options(
        EngineOptions::new(&dir_as_file)
            .with_home_dir(Some(fixture.home.clone()))
            .without_watcher(),
    );
    assert_reject(dir_engine.evaluate("click", None), "unreadable settings");
    assert!(dir_engine.settings_status().reason.is_some());

    // Fixing the file re-opens tools immediately (no cache).
    fixture.write_settings(&settings);
    assert_allow(engine.evaluate("click", None), "fixed settings");
    assert!(
        engine
            .snapshot()
            .tools
            .iter()
            .any(|tool| tool.def.name == "click")
    );

    // A file that disappears while the app runs closes everything too.
    fs::remove_file(fixture.settings_path()).expect("delete settings");
    let reason = assert_reject(
        engine.evaluate("click", None),
        "click after settings removed",
    );
    assert!(
        reason.contains("closed") && reason.contains("not found"),
        "{reason}"
    );
    assert!(engine.snapshot().tools.is_empty());
    let status = engine.settings_status();
    assert!(!status.valid);
    assert!(status.reason.unwrap_or_default().contains("not found"));

    // Restoring the file opens access again without a restart.
    fixture.write_settings(&settings);
    assert_allow(engine.evaluate("click", None), "restored settings");
}

#[test]
fn closed_groups_reject_their_tools_and_unknown_tools() {
    let fixture = Fixture::new("closed-groups");
    let engine = fixture.engine_with(&Settings::all_off());
    engine.set_cua_tools(
        1,
        vec![
            cua_tool("click", Some(false)),
            cua_tool("get_desktop_state", Some(true)),
        ],
    );

    assert!(engine.snapshot().tools.is_empty());
    assert_reject(engine.evaluate("click", None), "screen off cua tool");
    assert_reject(
        engine.evaluate("get_desktop_state", None),
        "screen off readonly tool",
    );
    assert_reject(
        engine.evaluate("fs_list", Some(&args(json!({})))),
        "files off",
    );
    assert_reject(
        engine.evaluate(
            "fs_read",
            Some(&args(
                json!({"path": fixture.project.join("inside.txt").to_string_lossy()}),
            )),
        ),
        "files off read",
    );
    assert_reject(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": fixture.project.join("new.txt").to_string_lossy(), "content": "x"}),
            )),
        ),
        "files off write",
    );
    assert_reject(
        engine.evaluate("run_exec", Some(&args(json!({"cmd": "git"})))),
        "commands off",
    );
    assert_reject(
        engine.evaluate(
            "agent_codex",
            Some(&args(json!({"task": "x", "cwd": fixture.project_path()}))),
        ),
        "agent codex off",
    );
    assert_reject(
        engine.evaluate(
            "agent_claude",
            Some(&args(json!({"task": "x", "cwd": fixture.project_path()}))),
        ),
        "agent claude off",
    );

    // Enabling screen exposes the injected cua tool but still rejects unknown tools.
    let mut settings = screen_on();
    settings.files.enabled = false;
    settings.commands.enabled = false;
    fixture.write_settings(&settings);
    engine.set_cua_tools(
        1,
        vec![
            cua_tool("click", Some(false)),
            cua_tool("check_for_update", Some(true)),
            cua_tool("install_ffmpeg", Some(false)),
        ],
    );
    assert_allow(engine.evaluate("click", None), "screen on click");
    assert_reject(engine.evaluate("definitely_unknown", None), "unknown tool");
    assert_reject(
        engine.evaluate("check_for_update", None),
        "filtered update tool",
    );
    assert_reject(
        engine.evaluate("install_ffmpeg", None),
        "filtered installer tool",
    );
}

#[test]
fn variant_settings_fields_parse_and_validate() {
    let fixture = Fixture::new("parse");
    fixture.write_raw(
        r#"
[limits]
concurrency = 2

[screen]
enabled = false

[files]
enabled = false
deny = ["~/Secret", "~/Denied"]

[commands]
enabled = true
deny = ["git", "rm"]
timeout_min = 15

[agents]
codex = true
claude = false
timeout_min = 45
"#,
    );
    let loaded = load_settings(fixture.settings_path());
    assert!(loaded.valid, "{:?}", loaded.reason);
    assert_eq!(loaded.settings.limits.concurrency, 2);
    assert!(!loaded.settings.screen.enabled);
    assert!(!loaded.settings.files.enabled);
    assert_eq!(
        loaded.settings.files.deny,
        vec!["~/Secret".to_string(), "~/Denied".to_string()]
    );
    assert!(loaded.settings.commands.enabled);
    assert_eq!(
        loaded.settings.commands.deny,
        vec!["git".to_string(), "rm".to_string()]
    );
    assert_eq!(loaded.settings.commands.timeout_min, 15);
    assert!(loaded.settings.agents.codex);
    assert!(!loaded.settings.agents.claude);
    assert_eq!(loaded.settings.agents.timeout_min, 45);

    let mut bad = Settings::default();
    bad.files.deny.push("relative".to_string());
    assert!(write_settings_atomic(fixture.settings_path(), &bad).is_err());
}

#[test]
fn any_absolute_or_tilde_path_is_allowed_except_denied_folders() {
    let fixture = Fixture::new("paths");
    let custom_denied = fixture.home.join("SecretDir");
    fs::create_dir_all(&custom_denied).expect("create custom denied");
    fs::write(custom_denied.join("file.txt"), "secret").expect("write secret");

    let mut settings = Settings::default();
    settings.files.deny.push("~/SecretDir".to_string());
    let engine = fixture.engine_with(&settings);

    // Any absolute path or ~/ path is allowed.
    assert_allow(
        engine.evaluate(
            "fs_read",
            Some(&args(
                json!({"path": fixture.project.join("inside.txt").to_string_lossy()}),
            )),
        ),
        "absolute read",
    );
    assert_allow(
        engine.evaluate(
            "fs_read",
            Some(&args(json!({"path": "~/Documents/notes.txt"}))),
        ),
        "tilde read",
    );
    assert_allow(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": "~/Documents/new.txt", "content": "x"}),
            )),
        ),
        "tilde new file",
    );
    assert_allow(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": fixture.other.join("new.txt").to_string_lossy(), "content": "x"}),
            )),
        ),
        "absolute new file",
    );
    assert_allow(
        engine.evaluate("fs_list", Some(&args(json!({"path": "~"})))),
        "list home",
    );
    assert_allow(
        engine.evaluate(
            "fs_list",
            Some(&args(
                json!({"path": fixture.temp.path().to_string_lossy()}),
            )),
        ),
        "list parent",
    );

    // Default credential denied folders refuse reads, writes, new targets and `..`.
    for (label, value) in [
        (
            "home ssh read",
            home_ssh(&fixture).to_string_lossy().into_owned(),
        ),
        ("tilde ssh read", "~/.ssh/id_test".to_string()),
        (
            "home ssh new write",
            format!("{}/new.txt", fixture.home.join(".ssh").display()),
        ),
        ("home ssh tilde new write", "~/.ssh/new.txt".to_string()),
        (
            "dotdot into ssh",
            format!("{}/../home/.ssh/id_test", fixture.project.display()),
        ),
    ] {
        let decision = if label.contains("write") {
            engine.evaluate(
                "fs_write",
                Some(&args(json!({"path": value, "content": "x"}))),
            )
        } else {
            engine.evaluate("fs_read", Some(&args(json!({"path": value}))))
        };
        let reason = assert_reject(decision, label);
        assert_forbidden(&reason, label);
    }

    // Custom denied folder and not-yet-existing target inside it.
    for (label, tool, value) in [
        (
            "custom read",
            "fs_read",
            custom_denied
                .join("file.txt")
                .to_string_lossy()
                .into_owned(),
        ),
        (
            "custom write new",
            "fs_write",
            custom_denied.join("new.txt").to_string_lossy().into_owned(),
        ),
        (
            "custom write nested new",
            "fs_write",
            custom_denied
                .join("sub/new.txt")
                .to_string_lossy()
                .into_owned(),
        ),
    ] {
        let decision = if tool == "fs_write" {
            engine.evaluate(tool, Some(&args(json!({"path": value, "content": "x"}))))
        } else {
            engine.evaluate(tool, Some(&args(json!({"path": value}))))
        };
        let reason = assert_reject(decision, label);
        assert_forbidden(&reason, label);
    }
    assert!(!custom_denied.join("new.txt").exists());
    assert!(!custom_denied.join("sub").exists());

    // The denied folder itself cannot be listed, but its parent can.
    assert_allow(
        engine.evaluate("fs_list", Some(&args(json!({"path": "~"})))),
        "list home with denied child",
    );
    let reason = assert_reject(
        engine.evaluate(
            "fs_list",
            Some(&args(json!({"path": custom_denied.to_string_lossy()}))),
        ),
        "list denied folder",
    );
    assert_forbidden(&reason, "list denied folder");

    // Letter case: on a case-insensitive filesystem the different-case path
    // still resolves to the real denied folder and is refused.
    if fixture.home.join("SECRETDIR").exists() {
        let reason = assert_reject(
            engine.evaluate(
                "fs_read",
                Some(&args(json!({"path": "~/SECRETDIR/file.txt"}))),
            ),
            "different letter case inside denied folder",
        );
        assert_forbidden(&reason, "letter case");
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let link = fixture.project.join("link-to-secret");
        symlink(&custom_denied, &link).expect("symlink to denied folder");
        let reason = assert_reject(
            engine.evaluate(
                "fs_read",
                Some(&args(
                    json!({"path": link.join("file.txt").to_string_lossy()}),
                )),
            ),
            "symlink into denied folder",
        );
        assert_forbidden(&reason, "symlink into denied folder");
        let reason = assert_reject(
            engine.evaluate(
                "fs_write",
                Some(&args(
                    json!({"path": link.join("new.txt").to_string_lossy(), "content": "x"}),
                )),
            ),
            "symlink new file into denied folder",
        );
        assert_forbidden(&reason, "symlink new file");
        symlink(
            custom_denied.join("missing.txt"),
            fixture.project.join("dangling-link"),
        )
        .expect("dangling symlink");
        let reason = assert_reject(
            engine.evaluate(
                "fs_write",
                Some(&args(json!({"path": fixture.project.join("dangling-link").to_string_lossy(), "content": "x"}))),
            ),
            "dangling symlink into denied folder",
        );
        assert_forbidden(&reason, "dangling symlink");
    }

    // Removing a default entry makes that credential folder accessible: there
    // is no invisible hard-coded reject left.
    let mut removed = settings.clone();
    removed.files.deny.retain(|entry| entry != "~/.ssh");
    fixture.write_settings(&removed);
    assert_allow(
        engine.evaluate(
            "fs_read",
            Some(&args(json!({"path": home_ssh(&fixture).to_string_lossy()}))),
        ),
        "default denied folder removed",
    );
}

fn home_ssh(fixture: &Fixture) -> PathBuf {
    fixture.home.join(".ssh").join("id_test")
}

#[test]
fn tinybot_own_data_folder_is_always_refused_by_file_tools() {
    let fixture = Fixture::new("own-folder");
    let mut settings = Settings::default();
    settings.files.deny.clear();
    let engine = fixture.engine_with(&settings);
    fs::create_dir_all(fixture.config_dir()).expect("config dir");

    // Its own settings file, credentials file, listing and new files are all refused.
    for (label, tool, raw, content) in [
        (
            "settings file",
            "fs_read",
            fixture.settings_path.to_string_lossy().into_owned(),
            None,
        ),
        (
            "credentials read",
            "fs_read",
            fixture
                .config_dir()
                .join("credentials.json")
                .to_string_lossy()
                .into_owned(),
            None,
        ),
        (
            "data folder write",
            "fs_write",
            fixture
                .config_dir()
                .join("new.txt")
                .to_string_lossy()
                .into_owned(),
            Some("x"),
        ),
        (
            "data folder list",
            "fs_list",
            fixture.config_dir().to_string_lossy().into_owned(),
            None,
        ),
    ] {
        let decision = match tool {
            "fs_write" => engine.evaluate(
                tool,
                Some(&args(json!({"path": raw, "content": content.unwrap()}))),
            ),
            "fs_list" => engine.evaluate(tool, Some(&args(json!({"path": raw})))),
            _ => engine.evaluate(tool, Some(&args(json!({"path": raw})))),
        };
        let reason = assert_reject(decision, label);
        assert_forbidden(&reason, label);
        assert!(reason.contains("tinybots"), "{label}: {reason}");
    }
    assert!(!fixture.config_dir().join("new.txt").exists());

    // A symlink to the data folder does not bypass the fixed rule.
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let link = fixture.project.join("data-link");
        symlink(fixture.config_dir(), &link).expect("symlink data folder");
        let reason = assert_reject(
            engine.evaluate(
                "fs_read",
                Some(&args(
                    json!({"path": link.join("settings.toml").to_string_lossy()}),
                )),
            ),
            "symlink to tinybots data folder",
        );
        assert_forbidden(&reason, "symlink data folder");
        assert!(reason.contains("tinybots"), "{reason}");
    }

    // Listing the parent that holds the data folder still works.
    assert_allow(
        engine.evaluate(
            "fs_list",
            Some(&args(
                json!({"path": fixture.temp.path().to_string_lossy()}),
            )),
        ),
        "list parent of data folder",
    );
}

#[test]
fn old_alias_form_gets_a_short_error_showing_the_new_form() {
    let fixture = Fixture::new("alias-form");
    let engine = fixture.engine_with(&Settings::default());
    for tool in ["fs_list", "fs_read", "fs_write"] {
        let value = match tool {
            "fs_write" => json!({"path": "proj:/new.txt", "content": "x"}),
            _ => json!({"path": "proj:/inside.txt"}),
        };
        let reason = assert_reject(engine.evaluate(tool, Some(&args(value))), tool);
        assert!(
            reason.contains("alias:/path") || reason.contains("no longer supported"),
            "{tool}: {reason}"
        );
        assert!(reason.contains("absolute path"), "{tool}: {reason}");
        assert!(reason.contains("~/"), "{tool}: {reason}");
        assert!(reason.len() < 240, "{tool}: message too long: {reason}");
    }
}

#[test]
fn fs_tools_reject_unknown_arguments_and_fs_write_requires_content() {
    let fixture = Fixture::new("fs-arguments");
    let engine = fixture.engine_with(&Settings::default());
    let inside = fixture.project.join("inside.txt");

    assert_allow(
        engine.evaluate(
            "fs_list",
            Some(&args(json!({"path": fixture.project_path()}))),
        ),
        "fs_list path",
    );
    assert_reject(
        engine.evaluate(
            "fs_list",
            Some(&args(json!({"path": fixture.project_path(), "extra": 1}))),
        ),
        "fs_list unknown argument",
    );
    assert_reject(
        engine.evaluate(
            "fs_read",
            Some(&args(json!({"path": inside.to_string_lossy(), "extra": 1}))),
        ),
        "fs_read unknown argument",
    );
    let new_file = fixture.project.join("new.txt");
    assert_reject(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": new_file.to_string_lossy(), "content": "x", "extra": 1}),
            )),
        ),
        "fs_write unknown argument",
    );
    assert_reject(
        engine.evaluate(
            "fs_write",
            Some(&args(json!({"path": new_file.to_string_lossy()}))),
        ),
        "fs_write missing content",
    );
    assert_reject(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": new_file.to_string_lossy(), "content": 5}),
            )),
        ),
        "fs_write non-string content",
    );
    assert_allow(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": new_file.to_string_lossy(), "content": ""}),
            )),
        ),
        "fs_write empty content",
    );
    let reason = assert_reject(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": fixture.project_path(), "content": "x"}),
            )),
        ),
        "fs_write directory target",
    );
    assert!(reason.contains("directory"), "{reason}");
}

#[test]
fn run_exec_deny_list_matches_name_file_name_and_resolved_target() {
    let fixture = Fixture::new("command-deny");
    let bin = fixture.temp.path().join("bin");
    fs::create_dir_all(&bin).expect("bin");
    let git = bin.join("git");
    let cargo = bin.join("cargo");
    fs::write(&git, "#!/bin/sh\n").expect("write git");
    fs::write(&cargo, "#!/bin/sh\n").expect("write cargo");
    let settings = commands_settings(&["git"]);
    let engine = fixture.engine_with(&settings);

    assert_allow(
        engine.evaluate(
            "run_exec",
            Some(&args(
                json!({"cmd": "cargo", "args": [], "cwd": fixture.project_path()}),
            )),
        ),
        "unlisted command allowed",
    );
    for (label, cmd) in [
        ("name as given", "git".to_string()),
        ("absolute path", git.to_string_lossy().into_owned()),
        (
            "absolute path with dotdot",
            format!("{}/../bin/git", bin.display()),
        ),
    ] {
        let reason = assert_reject(
            engine.evaluate(
                "run_exec",
                Some(&args(
                    json!({"cmd": cmd, "args": [], "cwd": fixture.project_path()}),
                )),
            ),
            label,
        );
        assert_forbidden(&reason, label);
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let named_symlink = bin.join("helper");
        symlink(&git, &named_symlink).expect("symlink helper to git");
        let link_as_absolute = bin.join("other-link");
        symlink(&git, &link_as_absolute).expect("symlink other");
        for (label, cmd) in [
            (
                "symlink whose name is not denied",
                named_symlink.to_string_lossy().into_owned(),
            ),
            (
                "symlink resolved target",
                link_as_absolute.to_string_lossy().into_owned(),
            ),
        ] {
            let reason = assert_reject(
                engine.evaluate(
                    "run_exec",
                    Some(&args(
                        json!({"cmd": cmd, "args": [], "cwd": fixture.project_path()}),
                    )),
                ),
                label,
            );
            assert_forbidden(&reason, label);
        }

        // A path-shaped deny entry also matches its resolved target.
        let path_denied = Settings {
            commands: CommandsSettings {
                enabled: true,
                deny: vec![git.to_string_lossy().into_owned()],
                timeout_min: 10,
            },
            ..Default::default()
        };
        fixture.write_settings(&path_denied);
        let reason = assert_reject(
            engine.evaluate(
                "run_exec",
                Some(&args(json!({"cmd": named_symlink.to_string_lossy(), "args": [], "cwd": fixture.project_path()}))),
            ),
            "absolute path denied entry",
        );
        assert_forbidden(&reason, "absolute path denied entry");
    }

    // Shell metacharacters in a plain command name are still rejected.
    for command in [
        "git; touch /tmp/pwned",
        "git status",
        "$(touch /tmp/pwned)",
        "`touch /tmp/pwned`",
        "git | cat",
    ] {
        assert_reject(
            engine.evaluate(
                "run_exec",
                Some(&args(
                    json!({"cmd": command, "args": [], "cwd": fixture.project_path()}),
                )),
            ),
            command,
        );
    }
}

#[test]
fn run_exec_checks_arguments_cwd_and_shell_or_env_wrappers() {
    let fixture = Fixture::new("wrappers");
    let mut settings = commands_settings(&["git", "rm"]);
    settings.files.deny.push("~/SecretDir".to_string());
    let secret_dir = fixture.home.join("SecretDir");
    fs::create_dir_all(&secret_dir).expect("secret dir");
    fs::write(secret_dir.join("file.txt"), "secret").expect("secret file");
    let engine = fixture.engine_with(&settings);

    // Ordinary command and optional cwd defaulting to home.
    assert_allow(
        engine.evaluate(
            "run_exec",
            Some(&args(json!({"cmd": "echo", "args": ["hello"]}))),
        ),
        "default cwd home",
    );
    assert_allow(
        engine.evaluate(
            "run_exec",
            Some(&args(
                json!({"cmd": "echo", "args": ["hello"], "cwd": fixture.other.to_string_lossy()}),
            )),
        ),
        "any non-denied cwd",
    );
    assert_allow(
        engine.evaluate(
            "run_exec",
            Some(&args(
                json!({"cmd": "echo", "args": ["--file=/tmp/not-denied"]}),
            )),
        ),
        "ordinary argument",
    );

    // Arguments that are paths inside denied folders are refused, including
    // relative paths resolved against the actual cwd (home by default).
    let reason = assert_reject(
        engine.evaluate(
            "run_exec",
            Some(&args(json!({"cmd": "cat", "args": [".ssh/id_test"]}))),
        ),
        "relative denied argument with default cwd",
    );
    assert_forbidden(&reason, "relative denied argument with default cwd");

    for (label, argument) in [
        ("tilde ssh argument", "~/.ssh/id_test".to_string()),
        (
            "absolute ssh argument",
            home_ssh(&fixture).to_string_lossy().into_owned(),
        ),
        (
            "absolute custom denied argument",
            secret_dir.join("file.txt").to_string_lossy().into_owned(),
        ),
        (
            "dotdot denied argument",
            format!("{}/../home/.ssh/id_test", fixture.project.display()),
        ),
        (
            "flag equals denied path",
            format!("--file={}", secret_dir.join("file.txt").display()),
        ),
        (
            "flag equals relative denied path",
            "--file=../home/.ssh/id_test".to_string(),
        ),
    ] {
        let reason = assert_reject(
            engine.evaluate(
                "run_exec",
                Some(&args(json!({"cmd": "cat", "args": [argument]}))),
            ),
            label,
        );
        assert_forbidden(&reason, label);
    }

    // cwd cannot be inside a denied folder, and must be a directory.
    for (label, cwd) in [
        ("cwd tilde ssh", "~/.ssh".to_string()),
        (
            "cwd custom denied",
            secret_dir.to_string_lossy().into_owned(),
        ),
        (
            "cwd missing",
            fixture
                .temp
                .path()
                .join("missing")
                .to_string_lossy()
                .into_owned(),
        ),
        (
            "cwd file",
            fixture
                .project
                .join("inside.txt")
                .to_string_lossy()
                .into_owned(),
        ),
    ] {
        assert_reject(
            engine.evaluate("run_exec", Some(&args(json!({"cmd": "echo", "cwd": cwd})))),
            label,
        );
    }

    // Shell and env wrappers cannot smuggle denied commands or denied paths.
    let ssh_path = home_ssh(&fixture).to_string_lossy().into_owned();
    let secret_path = secret_dir.join("file.txt").to_string_lossy().into_owned();
    let wrapper_cases: Vec<(&str, &str, Vec<String>)> = vec![
        (
            "sh script word",
            "sh",
            vec!["-c".to_string(), "git status".to_string()],
        ),
        (
            "bash absolute denied folder",
            "bash",
            vec!["-c".to_string(), format!("cat {secret_path}")],
        ),
        (
            "zsh tilde denied folder",
            "zsh",
            vec!["-c".to_string(), "cat ~/.ssh/id_test".to_string()],
        ),
        (
            "env command word",
            "env",
            vec!["FOO=1".to_string(), "git".to_string(), "status".to_string()],
        ),
        (
            "env absolute command",
            "env",
            vec![
                "FOO=1".to_string(),
                "/usr/bin/git".to_string(),
                "status".to_string(),
            ],
        ),
        (
            "sh line with denied rm",
            "sh",
            vec!["-c".to_string(), "echo hi && rm -rf /tmp/x".to_string()],
        ),
        (
            "sh denied folder variable",
            "sh",
            vec!["-c".to_string(), format!("cat {ssh_path}")],
        ),
    ];
    for (label, cmd, argv) in wrapper_cases {
        let reason = assert_reject(
            engine.evaluate(
                "run_exec",
                Some(&args(
                    json!({"cmd": cmd, "args": argv, "cwd": fixture.project_path()}),
                )),
            ),
            label,
        );
        assert_forbidden(&reason, label);
    }

    // Relative wrapper words resolve against the actual cwd, and shell
    // scripts expand $HOME and ${HOME}.
    for (label, cmd, argv, cwd) in [
        (
            "sh relative word from home",
            "sh",
            vec!["-c".to_string(), "cat .ssh/id_test".to_string()],
            fixture.home.to_string_lossy().into_owned(),
        ),
        (
            "sh relative dotdot from project",
            "sh",
            vec!["-c".to_string(), "cat ../home/.ssh/id_test".to_string()],
            fixture.project_path(),
        ),
        (
            "sh $HOME expansion",
            "sh",
            vec!["-c".to_string(), "cat $HOME/.ssh/id_test".to_string()],
            fixture.project_path(),
        ),
        (
            "sh ${HOME} expansion",
            "sh",
            vec!["-c".to_string(), "cat ${HOME}/.ssh/id_test".to_string()],
            fixture.project_path(),
        ),
        (
            "env relative file",
            "env",
            vec!["--file=../home/.ssh/id_test".to_string()],
            fixture.project_path(),
        ),
    ] {
        let reason = assert_reject(
            engine.evaluate(
                "run_exec",
                Some(&args(json!({"cmd": cmd, "args": argv, "cwd": cwd}))),
            ),
            label,
        );
        assert_forbidden(&reason, label);
    }

    // Ordinary relative words that do not resolve into a denied folder pass.
    assert_allow(
        engine.evaluate(
            "run_exec",
            Some(&args(
                json!({"cmd": "cat", "args": ["Documents/notes.txt"]}),
            )),
        ),
        "ordinary relative argument with default cwd",
    );
    assert_allow(
        engine.evaluate(
            "run_exec",
            Some(&args(json!({
                "cmd": "sh",
                "args": ["-c", "cat ../home/Documents/notes.txt"],
                "cwd": fixture.project_path()
            }))),
        ),
        "ordinary relative wrapper word",
    );

    for (label, cmd, argv) in [
        ("sh harmless script", "sh", vec!["-c", "echo hello"]),
        ("env harmless", "env", vec!["FOO=1", "echo", "hello"]),
    ] {
        let argv: Vec<String> = argv.into_iter().map(str::to_string).collect();
        assert_allow(
            engine.evaluate(
                "run_exec",
                Some(&args(
                    json!({"cmd": cmd, "args": argv, "cwd": fixture.project_path()}),
                )),
            ),
            label,
        );
    }

    // Wrapper check uses the resolved shell target too.
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let shell_link = fixture.temp.path().join("my-shell");
        symlink("/bin/sh", &shell_link).expect("symlink shell");
        let reason = assert_reject(
            engine.evaluate(
                "run_exec",
                Some(&args(
                    json!({"cmd": shell_link.to_string_lossy(), "args": ["-c", "git status"]}),
                )),
            ),
            "symlinked shell wrapper",
        );
        assert_forbidden(&reason, "symlinked shell wrapper");
    }

    // Argument validation still rejects NUL and wrong types/keys.
    for (label, value) in [
        ("NUL", json!({"cmd": "echo", "args": ["a\0b"]})),
        (
            "non-string args",
            json!({"cmd": "echo", "args": ["ok", 42]}),
        ),
        (
            "unknown key",
            json!({"cmd": "echo", "args": [], "shell": true}),
        ),
    ] {
        assert_reject(engine.evaluate("run_exec", Some(&args(value))), label);
    }
}

#[test]
fn wrapper_with_thousands_of_ordinary_words_is_fast() {
    let fixture = Fixture::new("wrapper-perf");
    let engine = fixture.engine_with(&Settings::default());
    let script = (0..5000)
        .map(|index| format!("word{index}"))
        .collect::<Vec<_>>()
        .join(" ");
    let started = Instant::now();
    let decision = engine.evaluate(
        "run_exec",
        Some(&args(json!({
            "cmd": "sh",
            "args": ["-c", script],
            "cwd": fixture.project_path()
        }))),
    );
    let elapsed = started.elapsed();
    assert_allow(decision, "ordinary wrapper words should be allowed");
    assert!(
        elapsed < Duration::from_secs(5),
        "5000-word wrapper check took {elapsed:?}; denied folders must resolve once per call"
    );
}

#[test]
fn agents_work_in_any_folder_not_denied_and_keep_switches() {
    let fixture = Fixture::new("agents-unit");
    let mut settings = agents_settings(true, false);
    settings.files.deny.push("~/SecretDir".to_string());
    let secret_dir = fixture.home.join("SecretDir");
    fs::create_dir_all(&secret_dir).expect("secret dir");
    let engine = fixture.engine_with(&settings);

    let snapshot = engine.snapshot();
    let names: BTreeSet<String> = snapshot
        .tools
        .iter()
        .map(|tool| tool.def.name.clone())
        .collect();
    assert!(names.contains("agent_codex"));
    assert!(!names.contains("agent_claude"));

    // Any folder that is not denied works, without an old folder root.
    assert_allow(
        engine.evaluate(
            "agent_codex",
            Some(&args(json!({"task": "hi", "cwd": fixture.project_path()}))),
        ),
        "codex in project",
    );
    assert_allow(
        engine.evaluate(
            "agent_codex",
            Some(&args(
                json!({"task": "hi", "cwd": fixture.other.to_string_lossy()}),
            )),
        ),
        "codex in other folder",
    );
    assert_allow(
        engine.evaluate(
            "agent_codex",
            Some(&args(
                json!({"task": "fix it; $(touch /tmp/pwned)", "cwd": "~/Documents"}),
            )),
        ),
        "codex task text is prompt text",
    );
    assert_reject(
        engine.evaluate(
            "agent_claude",
            Some(&args(json!({"task": "hi", "cwd": fixture.project_path()}))),
        ),
        "claude disabled",
    );
    assert_reject(
        engine.evaluate(
            "agent_codex",
            Some(&args(
                json!({"task": "hi", "cwd": secret_dir.to_string_lossy()}),
            )),
        ),
        "codex denied cwd",
    );
    let reason = assert_reject(
        engine.evaluate("agent_codex", Some(&args(json!({"task": "hi"})))),
        "codex missing cwd",
    );
    assert!(reason.contains("cwd"), "{reason}");
    assert_reject(
        engine.evaluate(
            "agent_claude",
            Some(&args(
                json!({"task": "hi", "extra": true, "cwd": fixture.project_path()}),
            )),
        ),
        "claude disabled with extra",
    );
    assert_reject(
        engine.evaluate(
            "agent_codex",
            Some(&args(
                json!({"task": "hi\0", "cwd": fixture.project_path()}),
            )),
        ),
        "codex NUL task",
    );

    // Flip the switches: claude on, codex off.
    settings.agents = AgentsSettings {
        codex: false,
        claude: true,
        timeout_min: 30,
        ..Default::default()
    };
    fixture.write_settings(&settings);
    let names: BTreeSet<String> = engine
        .snapshot()
        .tools
        .into_iter()
        .map(|tool| tool.def.name)
        .collect();
    assert!(names.contains("agent_claude"));
    assert!(!names.contains("agent_codex"));
    assert_reject(
        engine.evaluate(
            "agent_codex",
            Some(&args(json!({"task": "hi", "cwd": fixture.project_path()}))),
        ),
        "codex now disabled",
    );
    assert_allow(
        engine.evaluate(
            "agent_claude",
            Some(&args(
                json!({"task": "hi", "cwd": secret_dir.parent().unwrap().to_string_lossy()}),
            )),
        ),
        "claude enabled in home",
    );
}

#[test]
fn letter_case_matches_on_mac_and_windows_only() {
    let fixture = Fixture::new("case");
    // Remove the real .ssh folder so the denied folder itself does not exist yet.
    fs::remove_dir_all(fixture.home.join(".ssh")).expect("remove .ssh");
    let mut settings = Settings::default();
    settings.commands.deny = vec!["rm".to_string()];
    settings.files.deny = vec!["~/.ssh".to_string()];
    let engine = fixture.engine_with(&settings);

    let command = engine.evaluate(
        "run_exec",
        Some(&args(
            json!({"cmd": "RM", "args": [], "cwd": fixture.project_path()}),
        )),
    );
    let read = engine.evaluate("fs_read", Some(&args(json!({"path": "~/.SSH/new"}))));
    let write = engine.evaluate(
        "fs_write",
        Some(&args(json!({"path": "~/.SSH/new", "content": "x"}))),
    );
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        let reason = assert_reject(command, "uppercase denied command");
        assert_forbidden(&reason, "uppercase denied command");
        let reason = assert_reject(read, "missing denied folder different case read");
        assert_forbidden(&reason, "missing denied folder different case read");
        let reason = assert_reject(write, "missing denied folder different case write");
        assert_forbidden(&reason, "missing denied folder different case write");
    } else {
        assert_allow(command, "case-sensitive filesystem keeps RM distinct");
        let reason = assert_reject(read, "different-case path is not the denied folder");
        assert!(
            !reason.contains("forbidden"),
            "case-sensitive system must not treat .SSH as .ssh: {reason}"
        );
    }
}

#[test]
fn command_arguments_inside_tinybot_data_folder_are_refused() {
    let fixture = Fixture::new("cmd-own-folder");
    let engine = fixture.engine_with(&Settings::default());
    let settings_path = fixture.settings_path().to_string_lossy().into_owned();
    let cases = [
        (
            "absolute settings path argument",
            json!({"cmd": "cat", "args": [settings_path]}),
        ),
        (
            "flag equals settings path",
            json!({
                "cmd": "cat",
                "args": [format!("--file={}", fixture.settings_path().display())]
            }),
        ),
        (
            "relative settings path argument",
            json!({
                "cmd": "cat",
                "args": ["../config/settings.toml"],
                "cwd": fixture.project_path()
            }),
        ),
        (
            "wrapper settings path",
            json!({
                "cmd": "sh",
                "args": ["-c", format!("cat {}", fixture.settings_path().display())],
                "cwd": fixture.project_path()
            }),
        ),
    ];
    for (label, value) in cases {
        let reason = assert_reject(engine.evaluate("run_exec", Some(&args(value))), label);
        assert_forbidden(&reason, label);
        assert!(reason.contains("tinybots"), "{label}: {reason}");
    }
}

#[test]
fn reporting_lists_only_open_tools_with_kinds_readonly_and_stable_hash() {
    let fixture = Fixture::new("reporting");
    let mut settings = screen_on();
    settings.agents = AgentsSettings {
        codex: true,
        claude: false,
        timeout_min: 30,
        ..Default::default()
    };
    settings.limits = LimitsSettings { concurrency: 3 };

    let tools_list = json!({
        "tools": [
            {"name": "click", "description": "Click", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": false}},
            {"name": "list_apps", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": true}},
            {"name": "unknown_hint", "description": "No hint", "inputSchema": {"type": "object"}},
            {"name": "check_for_update", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": true}},
            {"name": "install_ffmpeg", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": false}},
            {"name": "install_extension", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": false}}
        ]
    });
    let cua =
        CuaAvailability::from_tools_list_result(7, &tools_list).expect("parse injected cua tools");
    fixture.write_settings(&settings);
    let engine = PermissionEngine::with_options(
        fixture
            .options()
            .with_cua(cua.generation, cua.tools.clone()),
    );

    let snapshot = engine.snapshot();
    assert_eq!(engine.concurrency(), 3);
    assert!(snapshot.tools_hash.starts_with("sha256:"));
    let hex = snapshot.tools_hash.trim_start_matches("sha256:");
    assert_eq!(hex.len(), 64);
    assert!(hex.chars().all(|ch| ch.is_ascii_hexdigit()));

    let names: Vec<String> = snapshot
        .tools
        .iter()
        .map(|tool| tool.def.name.clone())
        .collect();
    assert!(
        names.windows(2).all(|pair| pair[0] < pair[1]),
        "tools must be deterministically sorted: {names:?}"
    );

    let by_name = |name: &str| {
        snapshot
            .tools
            .iter()
            .find(|tool| tool.def.name == name)
            .unwrap_or_else(|| panic!("missing tool {name}"))
    };
    assert_eq!(by_name("click").kind, ToolKind::Screen);
    assert!(!by_name("click").readonly);
    assert_eq!(by_name("list_apps").kind, ToolKind::Screen);
    assert!(by_name("list_apps").readonly);
    assert_eq!(by_name("unknown_hint").kind, ToolKind::Screen);
    assert!(!by_name("unknown_hint").readonly);
    assert!(!names.contains(&"check_for_update".to_string()));
    assert!(!names.contains(&"install_ffmpeg".to_string()));
    assert!(!names.contains(&"install_extension".to_string()));

    assert_eq!(by_name("fs_list").kind, ToolKind::Fs);
    assert!(by_name("fs_list").readonly);
    assert_eq!(by_name("fs_read").kind, ToolKind::Fs);
    assert!(by_name("fs_read").readonly);
    assert_eq!(by_name("fs_write").kind, ToolKind::Fs);
    assert!(!by_name("fs_write").readonly);
    assert_eq!(by_name("run_exec").kind, ToolKind::Run);
    assert!(!by_name("run_exec").readonly);
    assert_eq!(by_name("agent_codex").kind, ToolKind::Agent);
    assert!(!by_name("agent_codex").readonly);

    // Reversed input order must yield the exact same sorted list and hash.
    let reversed_tools: Vec<CuaTool> = {
        let mut parsed: Vec<CuaTool> = cua.tools.clone();
        parsed.reverse();
        parsed
    };
    let other_engine = PermissionEngine::with_options(
        fixture
            .options()
            .with_cua(cua.generation, reversed_tools.clone()),
    );
    let other = other_engine.snapshot();
    assert_eq!(snapshot.tools, other.tools);
    assert_eq!(snapshot.tools_hash, other.tools_hash);

    let mut reversed_descriptors = snapshot.tools.clone();
    reversed_descriptors.reverse();
    assert_eq!(
        compute_tools_hash(&snapshot.tools),
        compute_tools_hash(&reversed_descriptors)
    );

    // Closing a group removes only its tools.
    fixture.write_settings(&Settings::all_off());
    assert!(engine.snapshot().tools.is_empty());

    let mut files_only = Settings::all_off();
    files_only.files.enabled = true;
    fixture.write_settings(&files_only);
    let names: BTreeSet<String> = engine
        .snapshot()
        .tools
        .into_iter()
        .map(|tool| tool.def.name)
        .collect();
    assert!(names.contains("fs_list"));
    assert!(names.contains("fs_read"));
    assert!(names.contains("fs_write"));
    assert!(!names.contains("run_exec"));

    let mut commands_only = Settings::all_off();
    commands_only.commands.enabled = true;
    fixture.write_settings(&commands_only);
    let names: BTreeSet<String> = engine
        .snapshot()
        .tools
        .into_iter()
        .map(|tool| tool.def.name)
        .collect();
    assert!(names.contains("run_exec"));
    assert!(!names.contains("fs_list"));
}

#[test]
fn old_format_settings_are_backed_up_and_converted_once_with_notice() {
    let fixture = Fixture::new("convert");
    let legacy = r#"# old v1 format settings
[limits]
concurrency = 4

[screen]
enabled = true

[[folders]]
alias = "proj"
path = "/tmp/proj"
mode = "rw"

[run]
enabled = true
allow = ["git", "rm"]
timeout_min = 17

[agents]
codex = true
claude = true
timeout_min = 22
"#;
    fixture.write_raw(legacy);

    let first = load_settings_full(fixture.settings_path());
    assert!(first.state.valid, "{:?}", first.state.reason);
    let converted = &first.state.settings;
    assert_eq!(converted.limits.concurrency, 4);
    assert!(converted.screen.enabled);
    assert!(converted.files.enabled);
    assert_eq!(converted.files.deny, Settings::default().files.deny);
    assert!(converted.commands.enabled);
    assert!(converted.commands.deny.is_empty());
    assert_eq!(converted.commands.timeout_min, 17);
    assert!(converted.agents.codex);
    assert!(converted.agents.claude);
    assert_eq!(converted.agents.timeout_min, 22);
    let notice = first.notice.expect("conversion notice");
    assert!(
        notice.contains("Bots can now use all files and commands"),
        "{notice}"
    );
    assert!(
        notice.contains("old folder and command lists no longer apply"),
        "{notice}"
    );
    assert!(notice.contains("settings.toml.v1.bak"), "{notice}");

    let backup = fixture.config_dir().join("settings.toml.v1.bak");
    assert!(
        backup.is_file(),
        "old file must be backed up beside the new one"
    );
    assert_eq!(fs::read_to_string(&backup).expect("backup"), legacy);
    let loaded_text = fs::read_to_string(fixture.settings_path()).expect("converted settings file");
    assert!(!loaded_text.contains("[[folders]]"), "{loaded_text}");
    assert!(!loaded_text.contains("allow"), "{loaded_text}");
    assert!(loaded_text.contains("[files]"), "{loaded_text}");
    assert!(loaded_text.contains("[commands]"), "{loaded_text}");

    // Converted once: the next load is the new format with no notice and no
    // additional backup.
    let second = load_settings_full(fixture.settings_path());
    assert!(second.state.valid);
    assert_eq!(second.notice, None);
    assert_eq!(second.state.settings, *converted);
    let backups: Vec<_> = fs::read_dir(fixture.config_dir())
        .expect("read config")
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().contains(".bak"))
        .collect();
    assert_eq!(backups.len(), 1, "expected exactly one backup");

    // An invalid old-format timeout fails closed instead of converting.
    let bad_fixture = Fixture::new("convert-bad");
    bad_fixture
        .write_raw("[folders]\nfolders = []\n[run]\nenabled = true\nallow = []\ntimeout_min = 0\n");
    let bad = load_settings_full(bad_fixture.settings_path());
    assert!(!bad.state.valid);
    assert!(bad.notice.is_none());
    assert!(
        !bad_fixture
            .config_dir()
            .join("settings.toml.v1.bak")
            .exists()
    );
}

#[test]
fn cua_generation_restart_and_settings_watcher_bump_subscription() {
    let fixture = Fixture::new("watch");
    let settings = screen_on();
    fixture.write_settings(&settings);

    let options = fixture
        .options()
        .with_cua(1, vec![cua_tool("click", Some(false))])
        .with_watcher(WatcherOptions {
            poll_interval: Duration::from_millis(10),
            debounce: Duration::from_millis(1000),
        });
    let engine = PermissionEngine::with_options(options);
    let mut receiver = engine.subscribe();
    let _ = receiver.borrow_and_update();

    let before_hash = engine.snapshot().tools_hash;
    engine.restart_cua_generation(2);
    assert!(receiver.has_changed().unwrap_or(false));
    let _ = receiver.borrow_and_update();
    assert_eq!(engine.snapshot().tools_hash, before_hash);

    engine.set_cua_tools(3, vec![cua_tool("click", Some(false))]);
    assert!(receiver.has_changed().unwrap_or(false));
    let _ = receiver.borrow_and_update();
    assert_eq!(engine.snapshot().tools_hash, before_hash);

    // Debounced burst: several rapid writes collapse into one status bump and
    // the final live file wins.
    let start_version = *receiver.borrow();
    for (enabled, concurrency) in [(true, 1), (false, 1), (true, 2)] {
        let next = Settings {
            screen: ScreenSettings { enabled },
            limits: LimitsSettings { concurrency },
            ..Default::default()
        };
        fixture.write_settings(&next);
    }
    assert!(
        wait_for_change(&mut receiver, Duration::from_secs(5)),
        "watcher did not observe burst"
    );
    thread::sleep(Duration::from_millis(250));
    let settled_version = *receiver.borrow();
    assert_eq!(
        settled_version,
        start_version + 1,
        "burst should be debounced into one bump (start={start_version}, settled={settled_version})"
    );
    assert!(
        engine
            .snapshot()
            .tools
            .iter()
            .any(|tool| tool.def.name == "click")
    );

    // Atomic replace.
    let replacement = fixture.temp.path().join("settings.replace");
    let replaced_settings = Settings::default();
    write_settings_atomic(&replacement, &replaced_settings).expect("write replacement");
    fs::rename(&replacement, fixture.settings_path()).expect("atomic replace");
    assert!(
        wait_for_change(&mut receiver, Duration::from_secs(5)),
        "watcher did not observe atomic replace"
    );
    let replaced_names: BTreeSet<String> = engine
        .snapshot()
        .tools
        .into_iter()
        .map(|tool| tool.def.name)
        .collect();
    assert!(replaced_names.contains("fs_read"));
    assert!(!replaced_names.contains("click"));

    // Delete: everything closes with a reason. Recreate: tools reopen and the
    // watcher keeps working.
    fs::remove_file(fixture.settings_path()).expect("delete settings");
    assert!(
        wait_for_change(&mut receiver, Duration::from_secs(5)),
        "watcher did not observe delete"
    );
    let deleted_status = engine.settings_status();
    assert!(!deleted_status.valid);
    assert!(
        deleted_status
            .reason
            .unwrap_or_default()
            .contains("not found")
    );
    assert!(engine.snapshot().tools.is_empty());

    fixture.write_settings(&settings);
    assert!(
        wait_for_change(&mut receiver, Duration::from_secs(5)),
        "watcher did not observe recreate"
    );
    assert!(
        engine
            .snapshot()
            .tools
            .iter()
            .any(|tool| tool.def.name == "click")
    );
}

#[test]
fn settings_tampering_mid_session_and_stale_tool_list_are_rejected_without_watcher() {
    let fixture = Fixture::new("tamper");
    let settings = screen_on();
    let engine = fixture.engine_with(&settings);
    engine.set_cua_tools(1, vec![cua_tool("click", Some(false))]);

    let stale_snapshot = engine.snapshot();
    let stale_names: BTreeSet<String> = stale_snapshot
        .tools
        .iter()
        .map(|tool| tool.def.name.clone())
        .collect();
    assert!(stale_names.contains("click"));
    assert!(stale_names.contains("fs_write"));
    assert!(stale_names.contains("run_exec"));
    assert_allow(engine.evaluate("click", None), "open before tamper");
    assert_allow(
        engine.evaluate(
            "run_exec",
            Some(&args(
                json!({"cmd": "git", "args": [], "cwd": fixture.project_path()}),
            )),
        ),
        "run before tamper",
    );

    // Tamper via atomic replace while the watcher is disabled.
    let replacement = fixture.temp.path().join("tamper.toml");
    let closed = Settings::all_off();
    write_settings_atomic(&replacement, &closed).expect("write closed settings");
    fs::rename(&replacement, fixture.settings_path()).expect("atomic tamper");
    let reason = assert_reject(
        engine.evaluate("click", None),
        "stale cua tool after closed settings",
    );
    assert!(reason.contains("screen") || reason.contains("not open"));
    assert_reject(
        engine.evaluate(
            "run_exec",
            Some(&args(
                json!({"cmd": "git", "args": [], "cwd": fixture.project_path()}),
            )),
        ),
        "stale run_exec after closed settings",
    );
    assert!(engine.snapshot().tools.is_empty());

    // Tamper to an invalid file: everything closes with a reason.
    fixture.write_raw("[screen]\nenabled = true\nbogus_key = 1\n");
    let reason = assert_reject(engine.evaluate("click", None), "invalid tamper");
    assert!(reason.contains("closed") || reason.contains("invalid"));
    assert!(engine.snapshot().tools.is_empty());
    assert!(!engine.settings_status().valid);

    // Restoring a valid file reopens access because there is no cached state.
    fixture.write_settings(&settings);
    assert_allow(engine.evaluate("click", None), "restored settings");
}

#[test]
fn default_watcher_polls_once_per_second_and_stops_promptly() {
    let options = WatcherOptions::default();
    assert_eq!(options.poll_interval, Duration::from_secs(1));

    let fixture = Fixture::new("watcher-default");
    fixture.write_settings(&screen_on());
    let started = Instant::now();
    let engine = PermissionEngine::with_options(fixture.options().with_watcher(options));
    assert!(engine.settings_status().valid);
    drop(engine);
    assert!(
        started.elapsed() < Duration::from_millis(500),
        "watcher shutdown waited for the poll interval: {:?}",
        started.elapsed()
    );
}

#[test]
fn safe_settings_writer_is_atomic_and_0600_on_unix() {
    let temp = TempDir::new("writer");
    let settings_path = temp
        .path()
        .join("nested")
        .join("config")
        .join("settings.toml");

    let mut settings = screen_on();
    settings.limits = LimitsSettings { concurrency: 4 };
    write_settings_atomic(&settings_path, &settings).expect("atomic write");

    assert!(settings_path.exists());
    let loaded = load_settings(&settings_path);
    assert!(loaded.valid, "round-trip parse failed: {:?}", loaded.reason);
    assert_eq!(loaded.settings, settings);
    let text = fs::read_to_string(&settings_path).expect("read settings");
    assert!(text.contains("[files]"), "{text}");
    assert!(text.contains("[commands]"), "{text}");
    assert!(!text.contains("allow"), "{text}");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&settings_path)
            .expect("metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "settings file must be 0600 on Unix");
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&settings_path, fs::Permissions::from_mode(0o644))
            .expect("loosen permissions");
    }
    let updated = Settings {
        agents: AgentsSettings {
            codex: true,
            claude: true,
            timeout_min: 20,
            ..Default::default()
        },
        ..Default::default()
    };
    write_settings_atomic(&settings_path, &updated).expect("atomic replace");
    assert_eq!(
        load_settings(&settings_path).settings,
        updated,
        "atomic replacement must fully replace the old content"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&settings_path)
            .expect("metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "replaced file must still be 0600");
    }

    let entries: Vec<String> = fs::read_dir(settings_path.parent().expect("parent"))
        .expect("read config dir")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(entries, vec!["settings.toml".to_string()]);

    let invalid = Settings {
        limits: LimitsSettings { concurrency: 0 },
        ..Default::default()
    };
    let error = write_settings_atomic(&settings_path, &invalid)
        .expect_err("invalid settings must not be written");
    assert!(matches!(error, SettingsWriteError::Invalid(_)));
    assert_eq!(load_settings(&settings_path).settings, updated);
}
