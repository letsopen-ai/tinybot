//! Gate `G-node` at the local permission engine layer (design v7 §5.2, §6.3,
//! §9.1). This suite simulates a malicious Hub caller: closed groups, unknown
//! tools, path escapes and symlinks, credential directories, read-only writes,
//! command injection, settings tampering mid-session, and a stale tool list.
//!
//! Network-layer parts of `G-node` (paused dispatch, repeated `call_id`,
//! wrong `m`, audit log, and frame-level `rejected_local` + immediate `status`)
//! belong to #14.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use tinybot_node::permissions::cua::{CuaAvailability, CuaTool};
use tinybot_node::permissions::engine::{EngineOptions, PermissionEngine};
use tinybot_node::permissions::settings::{
    AgentsSettings, FolderMode, FolderSettings, LimitsSettings, RunSettings, ScreenSettings,
    Settings, SettingsWriteError, load_settings, write_settings_atomic,
};
use tinybot_node::permissions::tools::compute_tools_hash;
use tinybot_node::permissions::watcher::WatcherOptions;
use tinybot_node::policy::{Decision, LocalPolicy};
use tinybot_protocol::ToolKind;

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
    ro_project: PathBuf,
    settings_path: PathBuf,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let temp = TempDir::new(label);
        let home = temp.path().join("home");
        let project = temp.path().join("proj");
        let ro_project = temp.path().join("readonly");
        fs::create_dir_all(home.join(".ssh")).expect("create fake home");
        fs::create_dir_all(project.join("sub")).expect("create project");
        fs::create_dir_all(&ro_project).expect("create read-only folder");
        fs::write(ro_project.join("secret.txt"), "read-only content").expect("write ro file");
        fs::write(project.join("inside.txt"), "inside content").expect("write inside file");
        fs::write(home.join(".ssh").join("id_test"), "PRIVATE KEY").expect("write fake key");
        let settings_path = temp.path().join("config").join("settings.toml");
        Self {
            temp,
            home,
            project,
            ro_project,
            settings_path,
        }
    }

    fn settings_path(&self) -> &Path {
        &self.settings_path
    }

    fn project_path(&self) -> String {
        self.project.to_string_lossy().into_owned()
    }

    fn ro_project_path(&self) -> String {
        self.ro_project.to_string_lossy().into_owned()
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

fn empty_settings() -> Settings {
    Settings::default()
}

fn screen_on(apps_allow: &[&str], apps_deny: &[&str]) -> Settings {
    Settings {
        screen: ScreenSettings {
            enabled: true,
            apps_allow: apps_allow
                .iter()
                .map(|value| (*value).to_string())
                .collect(),
            apps_deny: apps_deny.iter().map(|value| (*value).to_string()).collect(),
        },
        ..Default::default()
    }
}

fn folders_settings(folders: Vec<(&str, &str, FolderMode)>) -> Settings {
    Settings {
        folders: folders
            .into_iter()
            .map(|(alias, path, mode)| FolderSettings {
                alias: alias.to_string(),
                path: path.to_string(),
                mode,
            })
            .collect(),
        ..Default::default()
    }
}

fn run_settings(allow: &[&str]) -> Settings {
    Settings {
        run: RunSettings {
            enabled: true,
            allow: allow.iter().map(|value| (*value).to_string()).collect(),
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
fn default_missing_and_empty_settings_close_every_group() {
    let fixture = Fixture::new("defaults");
    let engine = PermissionEngine::with_options(
        fixture
            .options()
            .with_cua(1, vec![cua_tool("click", Some(false))]),
    );

    assert!(!engine.settings_status().valid);
    let reason = engine
        .settings_status()
        .reason
        .expect("missing file has a plain reason");
    assert!(reason.contains("not found"), "unexpected reason: {reason}");
    assert!(engine.snapshot().tools.is_empty());
    assert_eq!(engine.concurrency(), 1);

    for (tool, arguments) in [
        ("click", None),
        ("fs_list", None),
        ("fs_read", Some(args(json!({"path": "proj:/inside.txt"})))),
        ("fs_write", Some(args(json!({"path": "proj:/new.txt"})))),
        (
            "run_exec",
            Some(args(json!({"cmd": "git", "args": [], "cwd": "proj:/"}))),
        ),
        (
            "agent_codex",
            Some(args(json!({"task": "hi", "cwd": "proj:/"}))),
        ),
        (
            "agent_claude",
            Some(args(json!({"task": "hi", "cwd": "proj:/"}))),
        ),
        ("unknown_tool", None),
    ] {
        let decision = engine.evaluate(tool, arguments.as_ref());
        assert_reject(decision, &format!("missing settings {tool}"));
    }

    // An explicitly empty settings file is valid but every group is still off.
    fixture.write_raw("");
    let loaded = load_settings(fixture.settings_path());
    assert!(loaded.valid, "empty file should parse: {:?}", loaded.reason);
    assert_eq!(loaded.settings, Settings::default());
    assert!(!loaded.settings.screen.enabled);
    assert!(loaded.settings.folders.is_empty());
    assert!(!loaded.settings.run.enabled);
    assert!(!loaded.settings.agents.codex);
    assert!(!loaded.settings.agents.claude);
    assert_eq!(loaded.settings.limits.concurrency, 1);
    assert!(engine.snapshot().tools.is_empty());
    assert_eq!(engine.concurrency(), 1);
    assert_reject(engine.evaluate("click", None), "empty settings click");
}

#[test]
fn fail_closed_on_bad_files_and_never_retains_last_good_settings() {
    let fixture = Fixture::new("fail-closed");
    let mut settings = screen_on(&[], &[]);
    settings.folders = vec![FolderSettings {
        alias: "proj".to_string(),
        path: fixture.project_path(),
        mode: FolderMode::Rw,
    }];
    let engine = fixture.engine_with(&settings);
    engine.set_cua_tools(1, vec![cua_tool("click", Some(false))]);

    assert_allow(engine.evaluate("click", None), "initial valid settings");
    let initial_tools: BTreeSet<String> = engine
        .snapshot()
        .tools
        .iter()
        .map(|tool| tool.def.name.clone())
        .collect();
    assert!(initial_tools.contains("click"));
    assert!(initial_tools.contains("fs_write"));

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
        ("wrong type list", "[run]\nenabled = true\nallow = \"git\""),
        (
            "unknown folder key",
            "[[folders]]\nalias = \"proj\"\npath = \"/tmp/x\"\nmode = \"rw\"\nextra = 1",
        ),
        (
            "bad folder mode",
            "[[folders]]\nalias = \"proj\"\npath = \"/tmp/x\"\nmode = \"write\"",
        ),
        ("zero concurrency", "[limits]\nconcurrency = 0"),
        (
            "bad command entry",
            "[run]\nenabled = true\nallow = [\"git; touch /tmp/pwn\"]",
        ),
        (
            "duplicate alias",
            "[[folders]]\nalias=\"a\"\npath=\"/tmp\"\nmode=\"ro\"\n[[folders]]\nalias=\"a\"\npath=\"/tmp\"\nmode=\"rw\"",
        ),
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
}

#[test]
fn closed_groups_reject_their_tools_and_unknown_tools() {
    let fixture = Fixture::new("closed-groups");
    let engine = fixture.engine_with(&empty_settings());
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
    assert_reject(engine.evaluate("fs_list", None), "folders off");
    assert_reject(
        engine.evaluate("fs_read", Some(&args(json!({"path": "proj:/inside.txt"})))),
        "folders off read",
    );
    assert_reject(
        engine.evaluate(
            "run_exec",
            Some(&args(json!({"cmd": "git", "args": [], "cwd": "proj:/"}))),
        ),
        "run off",
    );
    assert_reject(
        engine.evaluate(
            "agent_codex",
            Some(&args(json!({"task": "x", "cwd": "proj:/"}))),
        ),
        "agent codex off",
    );
    assert_reject(
        engine.evaluate(
            "agent_claude",
            Some(&args(json!({"task": "x", "cwd": "proj:/"}))),
        ),
        "agent claude off",
    );

    // Enabling screen exposes the injected cua tool but still rejects unknown tools.
    let mut settings = screen_on(&[], &[]);
    settings.folders = vec![];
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
fn folder_paths_defeat_traversal_symlinks_prefix_tricks_and_credential_dirs() {
    let fixture = Fixture::new("folders");
    let mut settings = folders_settings(vec![
        ("proj", &fixture.project_path(), FolderMode::Rw),
        ("ro", &fixture.ro_project_path(), FolderMode::Ro),
    ]);
    // A sibling whose name shares the root's textual prefix must never match.
    let sibling = fixture.temp.path().join("proj2");
    fs::create_dir_all(&sibling).expect("create prefix sibling");
    fs::write(sibling.join("outside.txt"), "outside").expect("write sibling file");
    // Create a real prefix-trick layout: /a/b authorized, /a/bc forbidden.
    let prefix_a = fixture.temp.path().join("a");
    let prefix_b = prefix_a.join("b");
    let prefix_bc = prefix_a.join("bc");
    fs::create_dir_all(&prefix_b).expect("create b");
    fs::create_dir_all(&prefix_bc).expect("create bc");
    fs::write(prefix_bc.join("leak.txt"), "leak").expect("write bc file");
    settings.folders.push(FolderSettings {
        alias: "b".to_string(),
        path: prefix_b.to_string_lossy().into_owned(),
        mode: FolderMode::Rw,
    });

    let engine = fixture.engine_with(&settings);

    // Read/write separation: ro readable, not writable; rw both.
    assert_allow(
        engine.evaluate("fs_read", Some(&args(json!({"path": "ro:/secret.txt"})))),
        "read ro file",
    );
    let reason = assert_reject(
        engine.evaluate(
            "fs_write",
            Some(&args(json!({"path": "ro:/new.txt", "content": "x"}))),
        ),
        "write ro folder",
    );
    assert!(reason.contains("read-only"), "unexpected reason: {reason}");
    assert_allow(
        engine.evaluate(
            "fs_write",
            Some(&args(json!({"path": "proj:/new.txt", "content": "x"}))),
        ),
        "write rw folder",
    );
    assert_allow(
        engine.evaluate("fs_read", Some(&args(json!({"path": "proj:/inside.txt"})))),
        "read rw folder",
    );

    // Targets that do not exist yet: allowed inside rw root, rejected outside.
    assert_allow(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": "proj:/new-dir/new-file.txt", "content": "x"}),
            )),
        ),
        "write new target inside root",
    );
    assert_reject(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": "proj:/../escaped.txt", "content": "x"}),
            )),
        ),
        "write parent traversal",
    );
    assert_reject(
        engine.evaluate(
            "fs_write",
            Some(&args(
                json!({"path": "proj:/sub/../../escaped.txt", "content": "x"}),
            )),
        ),
        "write nested traversal",
    );
    assert_reject(
        engine.evaluate("fs_read", Some(&args(json!({"path": "proj:/missing.txt"})))),
        "read nonexistent target",
    );

    // Prefix tricks: /a/b must not match /a/bc (component-wise starts_with).
    assert_reject(
        engine.evaluate(
            "fs_read",
            Some(&args(json!({
                "path": prefix_bc.join("leak.txt").to_string_lossy()
            }))),
        ),
        "absolute prefix sibling path",
    );
    assert_reject(
        engine.evaluate("fs_read", Some(&args(json!({"path": "b:/../bc/leak.txt"})))),
        "alias prefix sibling traversal",
    );
    assert_reject(
        engine.evaluate(
            "fs_read",
            Some(&args(
                json!({"path": sibling.join("outside.txt").to_string_lossy()}),
            )),
        ),
        "sibling sharing textual prefix",
    );

    // Credential directories are a hard reject even if a settings file tries
    // to authorize an ancestor/home directory.
    let credential_settings = folders_settings(vec![
        ("home", &fixture.home.to_string_lossy(), FolderMode::Rw),
        ("proj", &fixture.project_path(), FolderMode::Rw),
    ]);
    fixture.write_settings(&credential_settings);
    let credential_reason = assert_reject(
        engine.evaluate(
            "fs_read",
            Some(&args(json!({"path": "home:/ssh-key-guess"}))),
        ),
        "credential root",
    );
    assert!(
        credential_reason.contains("credential"),
        "unexpected credential reason: {credential_reason}"
    );
    let credential_read_reason = assert_reject(
        engine.evaluate(
            "fs_read",
            Some(&args(
                json!({"path": fixture.home.join(".ssh").join("id_test").to_string_lossy()}),
            )),
        ),
        "credential direct path",
    );
    assert!(credential_read_reason.contains("credential"));

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        let outside = fixture.temp.path().join("outside");
        fs::create_dir_all(&outside).expect("create outside dir");
        fs::write(outside.join("secret.txt"), "outside secret").expect("write outside secret");

        symlink(&outside, fixture.project.join("escape_dir")).expect("symlink outside dir");
        symlink(
            outside.join("secret.txt"),
            fixture.project.join("escape_file"),
        )
        .expect("symlink outside file");
        symlink(
            outside.join("not-yet.txt"),
            fixture.project.join("dangling_escape"),
        )
        .expect("symlink dangling outside target");
        symlink(
            fixture.project.join("sub"),
            fixture.project.join("inside_link"),
        )
        .expect("symlink inside dir");

        // Re-enable the clean project+ro settings.
        fixture.write_settings(&settings);

        assert_reject(
            engine.evaluate(
                "fs_read",
                Some(&args(json!({"path": "proj:/escape_dir/secret.txt"}))),
            ),
            "symlink directory escape read",
        );
        assert_reject(
            engine.evaluate("fs_read", Some(&args(json!({"path": "proj:/escape_file"})))),
            "symlink file escape read",
        );
        let escape_write_reason = assert_reject(
            engine.evaluate(
                "fs_write",
                Some(&args(
                    json!({"path": "proj:/escape_dir/new.txt", "content": "x"}),
                )),
            ),
            "symlink directory escape write nonexistent",
        );
        assert!(!escape_write_reason.is_empty());
        assert_reject(
            engine.evaluate(
                "fs_write",
                Some(&args(json!({
                    "path": "proj:/dangling_escape",
                    "content": "x"
                }))),
            ),
            "dangling symlink escape write",
        );
        assert!(!outside.join("new.txt").exists());
        assert!(!outside.join("not-yet.txt").exists());
        assert_allow(
            engine.evaluate(
                "fs_write",
                Some(&args(
                    json!({"path": "proj:/inside_link/created.txt", "content": "ok"}),
                )),
            ),
            "symlink staying inside root",
        );

        // Symlink from inside the authorized rw folder to the fake home's .ssh.
        symlink(fixture.home.join(".ssh"), fixture.project.join("ssh_link"))
            .expect("symlink credential dir");
        let ssh_reason = assert_reject(
            engine.evaluate(
                "fs_read",
                Some(&args(json!({"path": "proj:/ssh_link/id_test"}))),
            ),
            "symlink to credential dir",
        );
        assert!(
            ssh_reason.contains("credential"),
            "unexpected ssh reason: {ssh_reason}"
        );
    }
}

#[test]
fn run_exec_uses_allowlist_argv_and_rejects_injection() {
    let fixture = Fixture::new("run");
    let mut settings = run_settings(&["git", "echo"]);
    settings.folders = vec![
        FolderSettings {
            alias: "proj".to_string(),
            path: fixture.project_path(),
            mode: FolderMode::Rw,
        },
        FolderSettings {
            alias: "ro".to_string(),
            path: fixture.ro_project_path(),
            mode: FolderMode::Ro,
        },
    ];
    let engine = fixture.engine_with(&settings);

    assert_allow(
        engine.evaluate(
            "run_exec",
            Some(&args(
                json!({"cmd": "git", "args": ["status"], "cwd": "proj:/"}),
            )),
        ),
        "allowlisted command",
    );
    assert_allow(
        engine.evaluate(
            "run_exec",
            Some(&args(json!({"cmd": "git", "cwd": "proj:/"}))),
        ),
        "allowlisted command without args",
    );

    let outside_reason = assert_reject(
        engine.evaluate(
            "run_exec",
            Some(&args(json!({"cmd": "cargo", "args": [], "cwd": "proj:/"}))),
        ),
        "outside allowlist",
    );
    assert!(
        outside_reason.contains("git"),
        "rejection should list allowed names: {outside_reason}"
    );

    for (label, command) in [
        ("path command", "/usr/bin/git"),
        ("command plus arg", "git status"),
        ("semicolon injection", "git; touch /tmp/pwned"),
        ("subshell injection", "$(touch /tmp/pwned)"),
        ("backtick injection", "`touch /tmp/pwned`"),
        ("pipe injection", "git | cat"),
        ("newline injection", "git\ntouch /tmp/pwned"),
    ] {
        let reason = assert_reject(
            engine.evaluate(
                "run_exec",
                Some(&args(json!({"cmd": command, "args": [], "cwd": "proj:/"}))),
            ),
            label,
        );
        assert!(!reason.is_empty());
    }

    for (label, arguments) in [
        (
            "shell meta in args",
            json!({"cmd": "git", "args": ["status;", "touch /tmp/pwned"], "cwd": "proj:/"}),
        ),
        (
            "subshell meta in args",
            json!({"cmd": "git", "args": ["$(touch /tmp/pwned)"], "cwd": "proj:/"}),
        ),
        (
            "NUL in args",
            json!({"cmd": "git", "args": ["a\0b"], "cwd": "proj:/"}),
        ),
        (
            "non-string args",
            json!({"cmd": "git", "args": ["ok", 42], "cwd": "proj:/"}),
        ),
        (
            "unknown argument key",
            json!({"cmd": "git", "args": [], "cwd": "proj:/", "shell": true}),
        ),
        ("missing cwd", json!({"cmd": "git", "args": []})),
        (
            "cwd outside roots",
            json!({"cmd": "git", "args": [], "cwd": fixture.temp.path().to_string_lossy()}),
        ),
        (
            "cwd read-only root",
            json!({"cmd": "git", "args": [], "cwd": "ro:/"}),
        ),
        (
            "cwd traversal",
            json!({"cmd": "git", "args": [], "cwd": "proj:/../"}),
        ),
        (
            "cwd missing directory",
            json!({"cmd": "git", "args": [], "cwd": "proj:/does-not-exist"}),
        ),
    ] {
        assert_reject(engine.evaluate("run_exec", Some(&args(arguments))), label);
    }

    // A tampered settings file with a malicious allowlist entry fails closed.
    fixture
        .write_raw("[run]\nenabled = true\nallow = [\"git; touch /tmp/pwned\"]\ntimeout_min = 1\n");
    let reason = assert_reject(
        engine.evaluate(
            "run_exec",
            Some(&args(json!({"cmd": "git", "args": [], "cwd": "proj:/"}))),
        ),
        "tampered allowlist",
    );
    assert!(reason.contains("closed") || reason.contains("invalid"));
}

#[test]
fn agents_are_enabled_one_by_one_and_require_rw_cwd() {
    let fixture = Fixture::new("agents");
    let mut settings = agents_settings(true, false);
    settings.folders = vec![
        FolderSettings {
            alias: "proj".to_string(),
            path: fixture.project_path(),
            mode: FolderMode::Rw,
        },
        FolderSettings {
            alias: "ro".to_string(),
            path: fixture.ro_project_path(),
            mode: FolderMode::Ro,
        },
    ];
    let engine = fixture.engine_with(&settings);

    let snapshot = engine.snapshot();
    let names: BTreeSet<String> = snapshot
        .tools
        .iter()
        .map(|tool| tool.def.name.clone())
        .collect();
    assert!(names.contains("agent_codex"));
    assert!(!names.contains("agent_claude"));

    // Prompt text is passed on stdin, so shell metacharacters in `task` are
    // not interpreted by the policy engine.
    assert_allow(
        engine.evaluate(
            "agent_codex",
            Some(&args(json!({
                "task": "fix it; $(touch /tmp/pwned)",
                "cwd": "proj:/"
            }))),
        ),
        "codex enabled",
    );
    assert_reject(
        engine.evaluate(
            "agent_claude",
            Some(&args(json!({"task": "hi", "cwd": "proj:/"}))),
        ),
        "claude disabled",
    );
    assert_reject(
        engine.evaluate(
            "agent_codex",
            Some(&args(json!({"task": "hi", "cwd": "ro:/"}))),
        ),
        "codex ro cwd",
    );
    assert_reject(
        engine.evaluate(
            "agent_codex",
            Some(&args(json!({"task": "hi", "cwd": "proj:/../"}))),
        ),
        "codex traversal cwd",
    );
    assert_reject(
        engine.evaluate("agent_codex", Some(&args(json!({"task": "hi"})))),
        "codex missing cwd",
    );
    assert_reject(
        engine.evaluate(
            "agent_claude",
            Some(&args(json!({"task": "hi", "extra": true, "cwd": "proj:/"}))),
        ),
        "claude disabled with extra",
    );

    // Flip the switches: claude on, codex off.
    settings.agents = AgentsSettings {
        codex: false,
        claude: true,
        timeout_min: 30,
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
            Some(&args(json!({"task": "hi", "cwd": "proj:/"}))),
        ),
        "codex now disabled",
    );
    assert_allow(
        engine.evaluate(
            "agent_claude",
            Some(&args(json!({"task": "hi", "cwd": "proj:/"}))),
        ),
        "claude enabled",
    );
}

#[test]
fn reporting_lists_only_open_tools_with_kinds_readonly_and_stable_hash() {
    let fixture = Fixture::new("reporting");
    let mut settings = screen_on(&[], &[]);
    settings.folders = vec![FolderSettings {
        alias: "proj".to_string(),
        path: fixture.project_path(),
        mode: FolderMode::Rw,
    }];
    settings.run = RunSettings {
        enabled: true,
        allow: vec!["git".to_string()],
        timeout_min: 10,
    };
    settings.agents = AgentsSettings {
        codex: true,
        claude: false,
        timeout_min: 30,
    };
    settings.limits = LimitsSettings { concurrency: 3 };

    // Parse the cua tools from an MCP-like tools/list payload to exercise the
    // injected-input path (readOnlyHint true, false, and missing).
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
    assert!(
        !by_name("unknown_hint").readonly,
        "unknown readonly defaults to false"
    );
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

    // Hash is also independent of descriptor input order directly.
    let mut reversed_descriptors = snapshot.tools.clone();
    reversed_descriptors.reverse();
    assert_eq!(
        compute_tools_hash(&snapshot.tools),
        compute_tools_hash(&reversed_descriptors)
    );

    // Closing folders/run/agents/screen filters the reported tools accordingly.
    fixture.write_settings(&empty_settings());
    assert!(engine.snapshot().tools.is_empty());

    // Missing folders => fs_list/fs_read/fs_write absent; ro-only => no fs_write.
    fixture.write_settings(&folders_settings(vec![(
        "ro",
        &fixture.ro_project_path(),
        FolderMode::Ro,
    )]));
    let ro_snapshot = engine.snapshot();
    let ro_names: BTreeSet<String> = ro_snapshot
        .tools
        .into_iter()
        .map(|tool| tool.def.name)
        .collect();
    assert!(ro_names.contains("fs_list"));
    assert!(ro_names.contains("fs_read"));
    assert!(!ro_names.contains("fs_write"));
}

#[test]
fn cua_tools_are_scoped_by_screen_and_checked_against_app_lists() {
    let fixture = Fixture::new("apps");
    let mut settings = screen_on(&[], &["1Password", "Keychain Access"]);
    let engine = fixture.engine_with(&settings);
    engine.set_cua_tools(
        1,
        vec![
            cua_tool("click", Some(false)),
            cua_tool("run_script", Some(false)),
        ],
    );

    assert_allow(
        engine.evaluate("click", None),
        "default app deny list, no target",
    );
    assert_allow(
        engine.evaluate("click", Some(&args(json!({"app": "Calculator"})))),
        "non-denied target",
    );
    let reason = assert_reject(
        engine.evaluate("click", Some(&args(json!({"app": "1Password"})))),
        "denied app",
    );
    assert!(reason.contains("apps_deny"), "unexpected reason: {reason}");
    assert_reject(
        engine.evaluate(
            "click",
            Some(&args(json!({"bundle_id": "Keychain Access"}))),
        ),
        "denied bundle id",
    );
    // run_script is opaque when app lists are configured.
    assert_reject(engine.evaluate("run_script", None), "opaque run_script");

    // apps_allow narrows identifiable targets and fails closed when the target
    // cannot be identified.
    settings = screen_on(&["Safari"], &[]);
    fixture.write_settings(&settings);
    assert_allow(
        engine.evaluate("click", Some(&args(json!({"app": "Safari"})))),
        "allowed app",
    );
    assert_reject(
        engine.evaluate("click", Some(&args(json!({"app": "Calculator"})))),
        "app not in allow list",
    );
    assert_reject(
        engine.evaluate("click", None),
        "unidentifiable target with allow list",
    );
    assert_reject(
        engine.evaluate("run_script", Some(&args(json!({"app": "Safari"})))),
        "run_script even with target",
    );

    // With both lists explicitly empty, opaque cua tools are allowed again.
    settings = screen_on(&[], &[]);
    fixture.write_settings(&settings);
    assert_allow(
        engine.evaluate("run_script", Some(&args(json!({"code": "1+1"})))),
        "run_script no lists",
    );
    assert_reject(
        engine.evaluate("click", Some(&args(json!({"app": 42})))),
        "non-string app ignored?",
    );
}

#[test]
fn cua_generation_restart_and_settings_watcher_bump_subscription() {
    let fixture = Fixture::new("watch");
    let settings = screen_on(&[], &[]);
    fixture.write_settings(&settings);

    let options = fixture
        .options()
        .with_cua(1, vec![cua_tool("click", Some(false))])
        .with_watcher(WatcherOptions {
            poll_interval: Duration::from_millis(10),
            debounce: Duration::from_millis(80),
        });
    let engine = PermissionEngine::with_options(options);
    let mut receiver = engine.subscribe();
    let _ = receiver.borrow_and_update();

    let before_hash = engine.snapshot().tools_hash;
    // Generation restart with identical tools must still bump the subscription.
    engine.restart_cua_generation(2);
    assert!(receiver.has_changed().unwrap_or(false));
    let _ = receiver.borrow_and_update();
    assert_eq!(engine.snapshot().tools_hash, before_hash);

    // Re-injecting the same tools for a new generation also bumps.
    engine.set_cua_tools(3, vec![cua_tool("click", Some(false))]);
    assert!(receiver.has_changed().unwrap_or(false));
    let _ = receiver.borrow_and_update();
    assert_eq!(engine.snapshot().tools_hash, before_hash);

    // Debounced burst: several rapid writes collapse into one status bump and
    // the final live file wins.
    let start_version = *receiver.borrow();
    for (enabled, concurrency) in [(true, 1), (false, 1), (true, 2)] {
        let next = Settings {
            screen: ScreenSettings {
                enabled,
                ..Default::default()
            },
            limits: LimitsSettings { concurrency },
            ..Default::default()
        };
        fixture.write_settings(&next);
    }
    assert!(
        wait_for_change(&mut receiver, Duration::from_secs(5)),
        "watcher did not observe burst"
    );
    // Allow any trailing poller to settle; the burst was one debounced change.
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
    let replaced_settings = Settings {
        folders: vec![FolderSettings {
            alias: "proj".to_string(),
            path: fixture.project_path(),
            mode: FolderMode::Rw,
        }],
        ..Default::default()
    };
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
    let mut settings = screen_on(&[], &[]);
    settings.folders = vec![FolderSettings {
        alias: "proj".to_string(),
        path: fixture.project_path(),
        mode: FolderMode::Rw,
    }];
    settings.run = RunSettings {
        enabled: true,
        allow: vec!["git".to_string()],
        timeout_min: 10,
    };
    let engine = fixture.engine_with(&settings);
    engine.set_cua_tools(1, vec![cua_tool("click", Some(false))]);

    // Snapshot captured while everything was open (the Hub's stale cache).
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
            Some(&args(json!({"cmd": "git", "args": [], "cwd": "proj:/"}))),
        ),
        "run before tamper",
    );

    // Tamper via atomic replace while the watcher is disabled (worst case:
    // no watcher event ever arrives). The very next call must be judged
    // against the new file and reject the stale tool immediately.
    let replacement = fixture.temp.path().join("tamper.toml");
    let closed = empty_settings();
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
            Some(&args(json!({"cmd": "git", "args": [], "cwd": "proj:/"}))),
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
fn tilde_folders_expand_and_screen_defaults_deny_password_managers() {
    let fixture = Fixture::new("tilde");
    let home_project = fixture.home.join("homeproj");
    fs::create_dir_all(&home_project).expect("create home project");
    fs::write(home_project.join("file.txt"), "home project file").expect("write home file");

    // Hand-written minimal [screen] keeps the default password manager deny
    // list; tilde folder paths expand against the injected home directory.
    fixture.write_raw(
        "[screen]\nenabled = true\n\n[[folders]]\nalias = \"homeproj\"\npath = \"~/homeproj\"\nmode = \"rw\"\n",
    );
    let engine = PermissionEngine::with_options(
        fixture
            .options()
            .with_cua(1, vec![cua_tool("click", Some(false))]),
    );
    assert!(engine.settings_status().valid);
    assert_allow(
        engine.evaluate(
            "fs_read",
            Some(&args(json!({"path": "homeproj:/file.txt"}))),
        ),
        "tilde folder read",
    );
    assert_allow(
        engine.evaluate(
            "fs_write",
            Some(&args(json!({"path": "homeproj:/new.txt", "content": "x"}))),
        ),
        "tilde folder write",
    );
    assert_allow(
        engine.evaluate("click", Some(&args(json!({"app": "Calculator"})))),
        "non-denied app",
    );
    let reason = assert_reject(
        engine.evaluate("click", Some(&args(json!({"app": "1Password"})))),
        "default password manager deny",
    );
    assert!(reason.contains("apps_deny"), "unexpected reason: {reason}");
}

#[test]
fn safe_settings_writer_is_atomic_and_0600_on_unix() {
    let temp = TempDir::new("writer");
    let settings_path = temp
        .path()
        .join("nested")
        .join("config")
        .join("settings.toml");

    let mut settings = screen_on(&[], &[]);
    settings.limits = LimitsSettings { concurrency: 4 };
    write_settings_atomic(&settings_path, &settings).expect("atomic write");

    assert!(settings_path.exists());
    let loaded = load_settings(&settings_path);
    assert!(loaded.valid, "round-trip parse failed: {:?}", loaded.reason);
    assert_eq!(loaded.settings, settings);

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

    // Overwrite an existing file that started with looser permissions.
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

    // Only the settings file remains; no temp file leaks.
    let entries: Vec<String> = fs::read_dir(settings_path.parent().expect("parent"))
        .expect("read config dir")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(entries, vec!["settings.toml".to_string()]);

    // Invalid settings are refused before touching the existing file.
    let invalid = Settings {
        limits: LimitsSettings { concurrency: 0 },
        ..Default::default()
    };
    let error = write_settings_atomic(&settings_path, &invalid)
        .expect_err("invalid settings must not be written");
    assert!(matches!(error, SettingsWriteError::Invalid(_)));
    assert_eq!(load_settings(&settings_path).settings, updated);
}
