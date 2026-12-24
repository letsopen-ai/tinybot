//! Windows executor tests through the real node client and live
//! `PermissionEngine` against a loopback fake Hub. They use real Windows
//! programs (`cmd.exe`, PowerShell and PING.EXE) and temporary folders only.
//!
//! Covered here, because the POSIX-script executor tests are Unix-only:
//! reading and writing a file, running a command and returning its output and
//! exit code, a denied command, the process-tree timeout, and local Stop
//! ending the whole process tree.

#![cfg(windows)]

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tinybots_node::audit::AuditLog;
use tinybots_node::client::{NodeConfig, NodeHandle, dummy_call_request, spawn_node};
use tinybots_node::clock::SystemClock;
use tinybots_node::executor::ToolExecutor;
use tinybots_node::executors::LocalExecutor;
use tinybots_node::identity::{MemoryKeyStore, NodeIdentity};
use tinybots_node::notify::{ActivityNotifier, NoopNotifier};
use tinybots_node::permissions::engine::{EngineOptions, PermissionEngine};
use tinybots_node::permissions::settings::{CommandsSettings, Settings, write_settings_atomic};
use tinybots_node::policy::LocalPolicy;
use tinybots_node::proxy::ProxyMode;
use tinybots_protocol::{Frame, Origin, Platform, ResultStatus};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::accept_async;
use tokio_tungstenite::tungstenite::Message;

struct Fixture {
    temp: tempfile::TempDir,
    home: PathBuf,
    proj: PathBuf,
    settings_path: PathBuf,
    fake_bin: PathBuf,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let temp = tempfile::Builder::new()
            .prefix(&format!("tinybot-win-{label}-"))
            .tempdir()
            .expect("tempdir");
        let home = temp.path().join("home");
        let proj = temp.path().join("proj");
        let fake_bin = temp.path().join("bin");
        fs::create_dir_all(home.join(".ssh")).expect("home");
        fs::create_dir_all(proj.join("sub")).expect("proj");
        fs::create_dir_all(&fake_bin).expect("bin");
        fs::write(proj.join("inside.txt"), "inside content").expect("write inside");
        fs::write(home.join(".ssh").join("id_test"), "PRIVATE KEY").expect("fake key");
        let settings_path = temp.path().join("config").join("settings.toml");
        Self {
            temp,
            home,
            proj,
            settings_path,
            fake_bin,
        }
    }

    fn default_settings(&self) -> Settings {
        Settings::default()
    }

    fn abs(&self, path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn write_settings(&self, settings: &Settings) {
        write_settings_atomic(&self.settings_path, settings).expect("write settings");
    }

    fn engine(&self) -> PermissionEngine {
        PermissionEngine::with_options(
            EngineOptions::new(&self.settings_path)
                .with_home_dir(Some(self.home.clone()))
                .without_watcher(),
        )
    }

    fn test_search_path(&self) -> OsString {
        let mut dirs = vec![self.fake_bin.clone()];
        if let Some(system_root) = std::env::var_os("SystemRoot") {
            let root = PathBuf::from(system_root);
            dirs.push(root.join("System32"));
            dirs.push(root.join("System32").join("WindowsPowerShell").join("v1.0"));
        }
        std::env::join_paths(dirs).expect("join test PATH")
    }
}

struct RunningNode {
    handle: NodeHandle,
    ws: WebSocketStream<TcpStream>,
    machine_id: String,
}

async fn spawn_and_connect(
    fixture: &Fixture,
    policy: Arc<dyn LocalPolicy>,
    executor: Arc<dyn ToolExecutor>,
) -> RunningNode {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let audit = Arc::new(AuditLog::new(
        fixture.temp.path().join("audit.jsonl"),
        Arc::new(SystemClock),
    ));
    let mut config = NodeConfig::new(
        "m_exec",
        "hub_main",
        Platform::Windows,
        format!("ws://127.0.0.1:{port}/ws/node"),
    );
    config.proxy_mode = ProxyMode::Direct;
    config.reconnect_initial_backoff = Duration::from_millis(30);
    config.reconnect_max_backoff = Duration::from_millis(120);
    config.connect_timeout = Duration::from_secs(3);
    config.handshake_timeout = Duration::from_secs(3);
    let handle = spawn_node(
        config,
        identity.clone(),
        policy,
        executor,
        audit,
        Arc::new(MemoryKeyStore::new()),
        Arc::new(ActivityNotifier::new(
            Arc::new(SystemClock),
            Arc::new(NoopNotifier),
        )),
    );

    let (tcp, _) = tokio::time::timeout(Duration::from_secs(3), listener.accept())
        .await
        .expect("accept timed out")
        .expect("accept");
    let mut ws = accept_async(tcp).await.expect("websocket accept");
    let hello = next_frame(&mut ws, Duration::from_secs(2))
        .await
        .expect("hello");
    match hello {
        Frame::Hello { m, .. } => assert_eq!(m, "m_exec"),
        other => panic!("expected hello, got {other:?}"),
    }
    send_frame(
        &mut ws,
        &Frame::Challenge {
            nonce: "n1".to_string(),
        },
    )
    .await;
    let auth = next_frame(&mut ws, Duration::from_secs(2))
        .await
        .expect("auth");
    match auth {
        Frame::Auth { sig } => {
            assert!(identity.verify_challenge("n1", "m_exec", "hub_main", &sig));
        }
        other => panic!("expected auth, got {other:?}"),
    }
    let status = next_frame(&mut ws, Duration::from_secs(2))
        .await
        .expect("status");
    assert!(
        matches!(status, Frame::Status { .. }),
        "expected status, got {status:?}"
    );
    RunningNode {
        handle,
        ws,
        machine_id: "m_exec".to_string(),
    }
}

async fn send_frame(ws: &mut WebSocketStream<TcpStream>, frame: &Frame) {
    let json = frame.to_json_string().expect("serialize frame");
    ws.send(Message::Text(json.into())).await.expect("send");
}

async fn next_frame(ws: &mut WebSocketStream<TcpStream>, timeout: Duration) -> Option<Frame> {
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return None;
        }
        match tokio::time::timeout(remaining, ws.next()).await {
            Err(_) | Ok(None) | Ok(Some(Err(_))) => return None,
            Ok(Some(Ok(Message::Close(_)))) => return None,
            Ok(Some(Ok(Message::Ping(payload)))) => {
                let _ = ws.send(Message::Pong(payload)).await;
            }
            Ok(Some(Ok(Message::Text(text)))) => {
                if let Ok(frame) = Frame::from_json_str(&text) {
                    if let Frame::Ping { ts } = &frame {
                        let pong = Frame::Pong { ts: *ts }.to_json_string().expect("pong");
                        let _ = ws.send(Message::Text(pong.into())).await;
                        continue;
                    }
                    if matches!(frame, Frame::Pong { .. }) {
                        continue;
                    }
                    return Some(frame);
                }
            }
            Ok(Some(Ok(_))) => {}
        }
    }
}

fn call_frame(node: &RunningNode, id: &str, tool: &str, args: Value) -> Frame {
    Frame::Call {
        m: node.machine_id.clone(),
        id: id.to_string(),
        bot: "bot_main".to_string(),
        bot_name: None,
        bot_avatar: None,
        origin: Origin::Chat,
        deadline_ms: None,
        mcp: dummy_call_request(tool, args.as_object().cloned().unwrap_or_default()),
    }
}

async fn await_result(node: &mut RunningNode, id: &str, timeout: Duration) -> Frame {
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let frame = next_frame(&mut node.ws, remaining)
            .await
            .expect("result frame");
        if let Frame::Result { id: result_id, .. } = &frame
            && result_id == id
        {
            return frame;
        }
    }
}

async fn call_tool(node: &mut RunningNode, id: &str, tool: &str, args: Value) -> Frame {
    let call = call_frame(node, id, tool, args);
    send_frame(&mut node.ws, &call).await;
    await_result(node, id, Duration::from_secs(15)).await
}

fn result_status(frame: &Frame) -> ResultStatus {
    match frame {
        Frame::Result { status, .. } => *status,
        other => panic!("expected result frame, got {other:?}"),
    }
}

fn result_error(frame: &Frame) -> String {
    match frame {
        Frame::Result { error, .. } => error.clone().unwrap_or_default(),
        other => panic!("expected result frame, got {other:?}"),
    }
}

fn result_text(frame: &Frame) -> String {
    let Frame::Result { mcp, .. } = frame else {
        panic!("expected result frame, got {frame:?}");
    };
    let response = mcp.as_ref().expect("mcp response");
    let result = response.result.as_ref().expect("mcp result");
    let mut text = String::new();
    if let Some(content) = result.get("content").and_then(Value::as_array) {
        for block in content {
            if let Some(chunk) = block.get("text").and_then(Value::as_str) {
                text.push_str(chunk);
            }
        }
    }
    text
}

fn process_tree_sleeper() -> &'static PathBuf {
    static PATH: OnceLock<PathBuf> = OnceLock::new();
    PATH.get_or_init(|| {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("support")
            .join("process_tree_sleeper.rs");
        let output = std::env::temp_dir()
            .join(format!(
                "tinybot-process-tree-sleeper-{}",
                std::process::id()
            ))
            .with_extension("exe");
        let status = Command::new("rustc")
            .arg("--edition")
            .arg("2021")
            .arg(&source)
            .arg("-o")
            .arg(&output)
            .status()
            .expect("run rustc for the process-tree sleeper");
        assert!(
            status.success(),
            "the process-tree sleeper failed to compile"
        );
        output
    })
}

fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    const STILL_ACTIVE: u32 = 259;
    // SAFETY: OpenProcess takes plain values; the handle is closed below.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut exit_code = 0u32;
        let ok = GetExitCodeProcess(handle, &mut exit_code);
        CloseHandle(handle);
        ok != 0 && exit_code == STILL_ACTIVE
    }
}

async fn wait_for_process_pair(path: &Path) -> (u32, u32) {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Ok(raw) = fs::read_to_string(path) {
            let mut parts = raw.split_whitespace();
            let parent = parts.next().and_then(|value| value.parse::<u32>().ok());
            let child = parts.next().and_then(|value| value.parse::<u32>().ok());
            if let (Some(parent), Some(child)) = (parent, child) {
                return (parent, child);
            }
        }
        assert!(
            Instant::now() < deadline,
            "the sleeper did not write its parent and child pids"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

async fn wait_until_gone(pid: u32) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while process_alive(pid) {
        assert!(Instant::now() < deadline, "process {pid} survived");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

#[tokio::test]
async fn files_read_and_write_through_node() {
    let fixture = Fixture::new("files");
    let settings = fixture.default_settings();
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = Arc::new(LocalExecutor::from_engine_with_search_path(
        &engine,
        fixture.test_search_path(),
    ));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let note = fixture.proj.join("note.txt");
    let frame = call_tool(
        &mut node,
        "c:write",
        "fs_write",
        json!({"path": fixture.abs(&note), "content": "hello from windows"}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::Ok, "{frame:?}");

    let frame = call_tool(
        &mut node,
        "c:read",
        "fs_read",
        json!({"path": fixture.abs(&note)}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::Ok, "{frame:?}");
    assert!(result_text(&frame).contains("hello from windows"));

    let key = fixture.home.join(".ssh").join("id_test");
    let frame = call_tool(
        &mut node,
        "c:denied-read",
        "fs_read",
        json!({"path": fixture.abs(&key)}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::RejectedLocal);

    node.handle.shutdown().await;
}

#[tokio::test]
async fn run_exec_returns_output_and_exit_code() {
    let fixture = Fixture::new("runexec");
    let settings = fixture.default_settings();
    fixture.write_settings(&settings);
    let project = fixture.abs(&fixture.proj);
    let engine = fixture.engine();
    let local = Arc::new(LocalExecutor::from_engine_with_search_path(
        &engine,
        fixture.test_search_path(),
    ));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let frame = call_tool(
        &mut node,
        "c:echo",
        "run_exec",
        json!({
            "cmd": "cmd.exe",
            "args": ["/C", "echo hello-windows"],
            "cwd": project.clone(),
        }),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::Ok, "{frame:?}");
    let text = result_text(&frame);
    assert!(text.contains("exit_code: 0"), "{text}");
    assert!(text.contains("hello-windows"), "{text}");

    let frame = call_tool(
        &mut node,
        "c:exit7",
        "run_exec",
        json!({
            "cmd": "cmd.exe",
            "args": ["/C", "exit /b 7"],
            "cwd": project,
        }),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::Ok, "{frame:?}");
    assert!(result_text(&frame).contains("exit_code: 7"));

    node.handle.shutdown().await;
}

#[tokio::test]
async fn run_exec_refuses_a_denied_command() {
    let fixture = Fixture::new("denied");
    let settings = Settings {
        commands: CommandsSettings {
            enabled: true,
            deny: vec!["cmd.exe".to_string()],
            timeout_min: 10,
        },
        ..Default::default()
    };
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = Arc::new(LocalExecutor::from_engine_with_search_path(
        &engine,
        fixture.test_search_path(),
    ));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let frame = call_tool(
        &mut node,
        "c:denied",
        "run_exec",
        json!({"cmd": "cmd.exe", "args": ["/C", "echo must-not-run"]}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::RejectedLocal);
    let reason = result_error(&frame);
    assert!(
        reason.contains("forbidden") && reason.contains("another way"),
        "{reason}"
    );

    node.handle.shutdown().await;
}

#[tokio::test]
async fn run_exec_timeout_kills_the_process_tree() {
    let fixture = Fixture::new("timeout");
    let settings = Settings {
        commands: CommandsSettings {
            enabled: true,
            deny: Vec::new(),
            timeout_min: 1,
        },
        ..Default::default()
    };
    fixture.write_settings(&settings);
    let project = fixture.abs(&fixture.proj);
    let sleeper = process_tree_sleeper();
    let pid_file = fixture.temp.path().join("timeout.pids");
    let engine = fixture.engine();
    let local = Arc::new(LocalExecutor::from_engine_with_search_path(
        &engine,
        fixture.test_search_path(),
    ));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let started = Instant::now();
    let call = call_frame(
        &node,
        "c:timeout",
        "run_exec",
        json!({
            "cmd": fixture.abs(sleeper),
            "args": ["--pid-file", fixture.abs(&pid_file)],
            "cwd": project,
        }),
    );
    send_frame(&mut node.ws, &call).await;
    let (parent, child) = wait_for_process_pair(&pid_file).await;
    assert!(
        started.elapsed() < Duration::from_secs(50),
        "the sleeper took too long; the one-minute timeout could have fired first"
    );
    assert!(
        process_alive(parent) && process_alive(child),
        "the sleeper parent and child must both be running before the timeout"
    );
    let frame = await_result(&mut node, "c:timeout", Duration::from_secs(90)).await;
    assert_eq!(result_status(&frame), ResultStatus::Timeout, "{frame:?}");
    assert!(result_error(&frame).contains("timed out"));
    wait_until_gone(parent).await;
    wait_until_gone(child).await;

    node.handle.shutdown().await;
}

#[tokio::test]
async fn local_stop_ends_the_whole_process_tree() {
    let fixture = Fixture::new("stop");
    let settings = fixture.default_settings();
    fixture.write_settings(&settings);
    let project = fixture.abs(&fixture.proj);
    let sleeper = process_tree_sleeper();
    let pid_file = fixture.temp.path().join("stop.pids");
    let engine = fixture.engine();
    let local = Arc::new(LocalExecutor::from_engine_with_search_path(
        &engine,
        fixture.test_search_path(),
    ));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let call = call_frame(
        &node,
        "c:stop",
        "run_exec",
        json!({
            "cmd": fixture.abs(sleeper),
            "args": ["--pid-file", fixture.abs(&pid_file)],
            "cwd": project,
        }),
    );
    send_frame(&mut node.ws, &call).await;
    let (parent, child) = wait_for_process_pair(&pid_file).await;
    assert!(
        process_alive(parent) && process_alive(child),
        "the sleeper parent and child must both be running before Stop"
    );

    // The local Stop button pauses the node, which cancels every in-flight
    // call; the parent, child and their process tree must be gone.
    node.handle.set_paused(true);
    let frame = await_result(&mut node, "c:stop", Duration::from_secs(15)).await;
    assert_eq!(result_status(&frame), ResultStatus::Cancelled, "{frame:?}");
    wait_until_gone(parent).await;
    wait_until_gone(child).await;

    node.handle.shutdown().await;
}
