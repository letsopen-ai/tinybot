//! Native local executor tests through the real node client and live
//! `PermissionEngine` against a loopback fake Hub. Only temporary directories
//! and fake child programs are used.
//!
//! The fake child programs are POSIX shell scripts, and several tests rely on
//! Unix process groups, symlinks and permission bits. They run on the Unix CI
//! runners; Windows path, deny-rule and screen-session behaviour has its own
//! unit tests in `src/permissions/folders.rs` and `src/screen/permissions.rs`.

#![cfg(unix)]

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tinybots_node::audit::AuditLog;
use tinybots_node::client::{NodeConfig, NodeHandle, dummy_call_request, spawn_node};
use tinybots_node::clock::SystemClock;
use tinybots_node::executor::{CancelToken, ExecutionRequest, ExecutorFuture, ToolExecutor};
use tinybots_node::executors::{AppExecutor, LocalExecutor};
use tinybots_node::identity::{MemoryKeyStore, NodeIdentity};
use tinybots_node::notify::{ActivityNotifier, NoopNotifier};
use tinybots_node::permissions::engine::{EngineOptions, PermissionEngine};
use tinybots_node::permissions::settings::{
    AgentsSettings, CommandsSettings, Settings, write_settings_atomic,
};
use tinybots_node::policy::{Decision, LocalPolicy, ToolSnapshot};
use tinybots_node::proxy::ProxyMode;
use tinybots_protocol::{Frame, McpToolsCallRequest, Origin, Platform, ResultStatus};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::accept_async;
use tokio_tungstenite::tungstenite::Message;

// ---- fixtures and helpers ----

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
            .prefix(&format!("tinybot-exec-{label}-"))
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

    fn local_with_engine(
        &self,
        engine: &PermissionEngine,
        search_path: Option<OsString>,
    ) -> Arc<LocalExecutor> {
        match search_path {
            Some(path) => Arc::new(LocalExecutor::from_engine_with_search_path(engine, path)),
            None => Arc::new(LocalExecutor::from_engine(engine)),
        }
    }

    fn test_search_path(&self, extra: &[&str]) -> OsString {
        let mut dirs: Vec<PathBuf> = vec![self.fake_bin.clone()];
        for path in extra {
            dirs.push(PathBuf::from(path));
        }
        for path in ["/usr/bin", "/bin"] {
            let path = PathBuf::from(path);
            if !dirs.contains(&path) {
                dirs.push(path);
            }
        }
        std::env::join_paths(dirs).expect("join test PATH")
    }

    fn fake_bin_only(&self) -> OsString {
        std::env::join_paths([self.fake_bin.clone()]).expect("join fake bin PATH")
    }
}

fn write_script(path: &Path, body: &str) {
    fs::write(path, body).expect("write fake program");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).expect("chmod fake program");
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
        Platform::Macos,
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
    let hello = next_frame(&mut ws, Duration::from_secs(2), true)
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
    let auth = next_frame(&mut ws, Duration::from_secs(2), true)
        .await
        .expect("auth");
    match auth {
        Frame::Auth { sig } => {
            assert!(identity.verify_challenge("n1", "m_exec", "hub_main", &sig));
        }
        other => panic!("expected auth, got {other:?}"),
    }
    let status = next_frame(&mut ws, Duration::from_secs(2), true)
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

async fn next_frame(
    ws: &mut WebSocketStream<TcpStream>,
    timeout: Duration,
    _auto_pong: bool,
) -> Option<Frame> {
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

async fn call_tool(node: &mut RunningNode, id: &str, tool: &str, args: Value) -> Frame {
    let arguments = args.as_object().cloned().unwrap_or_default();
    let call = Frame::Call {
        m: node.machine_id.clone(),
        id: id.to_string(),
        bot: "bot_main".to_string(),
        bot_name: None,
        bot_avatar: None,
        origin: Origin::Chat,
        deadline_ms: None,
        mcp: dummy_call_request(tool, arguments),
    };
    send_frame(&mut node.ws, &call).await;
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let frame = next_frame(&mut node.ws, remaining, true)
            .await
            .expect("result frame");
        if let Frame::Result { id: result_id, .. } = &frame
            && result_id == id
        {
            return frame;
        }
    }
}

fn assert_ok_result(frame: &Frame) -> (String, bool) {
    match frame {
        Frame::Result {
            status, mcp, error, ..
        } => {
            assert_eq!(
                *status,
                ResultStatus::Ok,
                "unexpected result: {frame:?} error={error:?}"
            );
            let response = mcp.as_ref().expect("mcp response");
            let result = response.result.as_ref().expect("mcp result");
            let is_error = result
                .get("isError")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut text = String::new();
            if let Some(content) = result.get("content").and_then(Value::as_array) {
                for block in content {
                    if let Some(chunk) = block.get("text").and_then(Value::as_str) {
                        text.push_str(chunk);
                    }
                }
            }
            (text, is_error)
        }
        other => panic!("expected result frame, got {other:?}"),
    }
}

fn result_error(frame: &Frame) -> String {
    match frame {
        Frame::Result { error, .. } => error.clone().unwrap_or_default(),
        other => panic!("expected result frame, got {other:?}"),
    }
}

fn result_status(frame: &Frame) -> ResultStatus {
    match frame {
        Frame::Result { status, .. } => *status,
        other => panic!("expected result frame, got {other:?}"),
    }
}

// ---- folder tests ----

#[tokio::test]
async fn folder_tools_work_through_node_client() {
    let fixture = Fixture::new("folders");
    let settings = fixture.default_settings();
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    // fs_list without path lists the home folder, including denied entries by
    // name only.
    let frame = call_tool(&mut node, "c:list-home", "fs_list", json!({})).await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains(".ssh/"), "{text}");

    // fs_list with any absolute path lists entries.
    let frame = call_tool(
        &mut node,
        "c:list2",
        "fs_list",
        json!({"path": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("inside.txt"), "{text}");
    assert!(text.contains("sub/"), "{text}");

    // The old alias:/path form gets a short error showing the new form.
    let frame = call_tool(
        &mut node,
        "c:old-form",
        "fs_read",
        json!({"path": "proj:/inside.txt"}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::RejectedLocal);
    let reason = result_error(&frame);
    assert!(
        reason.contains("alias:/path") || reason.contains("no longer supported"),
        "{reason}"
    );
    assert!(
        reason.contains("absolute path") && reason.contains("~/"),
        "{reason}"
    );

    // fs_read returns text as text.
    let frame = call_tool(
        &mut node,
        "c:read",
        "fs_read",
        json!({"path": fixture.abs(&fixture.proj.join("inside.txt"))}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert_eq!(text, "inside content");

    // `~` paths resolve against the configured home folder.
    fs::write(fixture.home.join("outside-read.txt"), "home file").expect("write home file");
    let frame = call_tool(
        &mut node,
        "c:tilde-read",
        "fs_read",
        json!({"path": "~/outside-read.txt"}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert_eq!(text, "home file");

    // fs_write writes through temp + rename and is readable afterwards.
    let new_txt = fixture.abs(&fixture.proj.join("new.txt"));
    let frame = call_tool(
        &mut node,
        "c:write",
        "fs_write",
        json!({"path": new_txt, "content": "written by bot"}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert_eq!(
        fs::read_to_string(fixture.proj.join("new.txt")).expect("written file"),
        "written by bot"
    );
    let leftovers: Vec<_> = fs::read_dir(&fixture.proj)
        .expect("read proj")
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().contains("tinybot-"))
        .collect();
    assert!(leftovers.is_empty(), "temporary files left behind");
    let frame = call_tool(
        &mut node,
        "c:read2",
        "fs_read",
        json!({"path": fixture.abs(&fixture.proj.join("new.txt"))}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert_eq!(text, "written by bot");

    // Binary content gets a clear message.
    fs::write(fixture.proj.join("bin.dat"), [0u8, 159, 146, 150]).expect("binary");
    let frame = call_tool(
        &mut node,
        "c:bin",
        "fs_read",
        json!({"path": fixture.abs(&fixture.proj.join("bin.dat"))}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(is_error, "binary read should report an error: {text}");
    assert!(text.contains("binary"), "{text}");

    // Files over 1 MiB are refused rather than truncated silently.
    fs::write(fixture.proj.join("big.txt"), vec![b'a'; 1024 * 1024 + 1]).expect("big file");
    let frame = call_tool(
        &mut node,
        "c:big",
        "fs_read",
        json!({"path": fixture.abs(&fixture.proj.join("big.txt"))}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(is_error, "oversized read should report an error: {text}");
    assert!(text.contains("1 MiB"), "{text}");

    // Default credential folder denies reading and clearly says the user forbade it.
    let secret = fixture.home.join(".ssh").join("id_test");
    let frame = call_tool(
        &mut node,
        "c:ssh",
        "fs_read",
        json!({"path": secret.to_string_lossy()}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::RejectedLocal);
    let reason = result_error(&frame);
    assert!(reason.contains("forbidden"), "{reason}");
    assert!(reason.contains("another way"), "{reason}");

    node.handle.shutdown().await;
}

#[cfg(unix)]
#[tokio::test]
async fn fs_write_preserves_existing_permissions_and_default_for_new_files() {
    use std::os::unix::fs::PermissionsExt;

    let fixture = Fixture::new("fs-perms");
    fixture.write_settings(&fixture.default_settings());
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let executable = fixture.proj.join("run.sh");
    fs::write(&executable, "old script").expect("write executable");
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).expect("chmod 0755");
    let private = fixture.proj.join("private.txt");
    fs::write(&private, "old private").expect("write private");
    fs::set_permissions(&private, fs::Permissions::from_mode(0o600)).expect("chmod 0600");

    for (id, path, content) in [
        ("c:write-exec", fixture.abs(&executable), "new script"),
        ("c:write-priv", fixture.abs(&private), "new private"),
    ] {
        let frame = call_tool(
            &mut node,
            id,
            "fs_write",
            json!({"path": path, "content": content}),
        )
        .await;
        let (text, is_error) = assert_ok_result(&frame);
        assert!(!is_error, "{text}");
    }
    assert_eq!(
        fs::metadata(&executable)
            .expect("executable meta")
            .permissions()
            .mode()
            & 0o777,
        0o755
    );
    assert_eq!(
        fs::metadata(&private)
            .expect("private meta")
            .permissions()
            .mode()
            & 0o777,
        0o600
    );

    // New files keep the normal default mode dictated by the process umask.
    let control = fixture.proj.join("control-default");
    fs::write(&control, "control").expect("write control");
    let control_mode = fs::metadata(&control)
        .expect("control meta")
        .permissions()
        .mode()
        & 0o777;

    let frame = call_tool(
        &mut node,
        "c:write-new",
        "fs_write",
        json!({"path": fixture.abs(&fixture.proj.join("fresh.txt")), "content": "fresh"}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    let fresh_mode = fs::metadata(fixture.proj.join("fresh.txt"))
        .expect("fresh meta")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(fresh_mode, control_mode);

    node.handle.shutdown().await;
}

#[tokio::test]
async fn denied_folder_refuses_read_and_writes_through_node_and_can_be_removed() {
    let fixture = Fixture::new("denied");
    let denied_dir = fixture.temp.path().join("denied");
    fs::create_dir_all(denied_dir.join("sub")).expect("denied dir");
    fs::write(denied_dir.join("secret.txt"), "denied content").expect("write denied");
    let mut settings = fixture.default_settings();
    settings
        .files
        .deny
        .push(denied_dir.to_string_lossy().into_owned());
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    // Reading an existing file, a new file target and `..` into the folder are all refused.
    for (id, tool, args) in [
        (
            "c:denied-read",
            "fs_read",
            json!({"path": denied_dir.join("secret.txt").to_string_lossy()}),
        ),
        (
            "c:denied-write",
            "fs_write",
            json!({"path": denied_dir.join("new.txt").to_string_lossy(), "content": "nope"}),
        ),
        (
            "c:denied-new-sub",
            "fs_write",
            json!({"path": denied_dir.join("sub/new.txt").to_string_lossy(), "content": "nope"}),
        ),
        (
            "c:denied-dotdot",
            "fs_read",
            json!({"path": format!("{}/../denied/secret.txt", fixture.proj.display())}),
        ),
    ] {
        let frame = call_tool(&mut node, id, tool, args).await;
        assert_eq!(result_status(&frame), ResultStatus::RejectedLocal, "{id}");
        let reason = result_error(&frame);
        assert!(reason.contains("forbidden"), "{id}: {reason}");
        assert!(reason.contains("another way"), "{id}: {reason}");
    }
    assert!(!denied_dir.join("new.txt").exists());
    assert!(!denied_dir.join("sub/new.txt").exists());

    // Listing the parent still works and the denied child appears by name.
    let frame = call_tool(
        &mut node,
        "c:list-parent",
        "fs_list",
        json!({"path": fixture.temp.path().to_string_lossy()}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("denied/"), "{text}");

    // Opening the denied child itself is refused.
    let frame = call_tool(
        &mut node,
        "c:list-denied",
        "fs_list",
        json!({"path": denied_dir.to_string_lossy()}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::RejectedLocal);

    // Removing the entry (an ordinary visible default entry can be removed) opens it.
    settings
        .files
        .deny
        .retain(|entry| entry != &denied_dir.to_string_lossy());
    fixture.write_settings(&settings);
    let frame = call_tool(
        &mut node,
        "c:allowed-read",
        "fs_read",
        json!({"path": denied_dir.join("secret.txt").to_string_lossy()}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert_eq!(text, "denied content");

    node.handle.shutdown().await;
}

#[cfg(unix)]
struct SwapSymlinkPolicy {
    inner: Arc<PermissionEngine>,
    link_dir: PathBuf,
    denied_dir: PathBuf,
    swapped: AtomicBool,
}

#[cfg(unix)]
impl LocalPolicy for SwapSymlinkPolicy {
    fn evaluate(
        &self,
        tool_name: &str,
        arguments: Option<&serde_json::Map<String, Value>>,
    ) -> Decision {
        let decision = self.inner.evaluate(tool_name, arguments);
        if tool_name == "fs_read"
            && matches!(decision, Decision::Allow)
            && !self.swapped.swap(true, Ordering::SeqCst)
        {
            let _ = fs::remove_dir_all(&self.link_dir);
            std::os::unix::fs::symlink(&self.denied_dir, &self.link_dir)
                .expect("swap directory for denied symlink");
        }
        decision
    }

    fn snapshot(&self) -> ToolSnapshot {
        self.inner.snapshot()
    }

    fn concurrency(&self) -> usize {
        self.inner.concurrency()
    }

    fn subscribe(&self) -> watch::Receiver<u64> {
        self.inner.subscribe()
    }
}

#[cfg(unix)]
#[tokio::test]
async fn folder_escape_through_symlink_swapped_after_policy_check_is_rejected() {
    let fixture = Fixture::new("symlink");
    let link_dir = fixture.proj.join("link");
    let denied_dir = fixture.temp.path().join("denied");
    fs::create_dir_all(&link_dir).expect("safe dir");
    fs::create_dir_all(&denied_dir).expect("denied dir");
    fs::write(link_dir.join("secret.txt"), "safe inside content").expect("safe file");
    fs::write(denied_dir.join("secret.txt"), "DENIED SECRET").expect("denied file");

    let mut settings = fixture.default_settings();
    settings
        .files
        .deny
        .push(denied_dir.to_string_lossy().into_owned());
    fixture.write_settings(&settings);
    let engine = Arc::new(fixture.engine());
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(SwapSymlinkPolicy {
        inner: Arc::clone(&engine),
        link_dir: link_dir.clone(),
        denied_dir: denied_dir.clone(),
        swapped: AtomicBool::new(false),
    });
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let path = fixture.abs(&link_dir.join("secret.txt"));
    let frame = call_tool(&mut node, "c:symlink", "fs_read", json!({"path": path})).await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(is_error, "escaped symlink must be rejected: {text}");
    assert!(!text.contains("DENIED SECRET"), "{text}");
    assert!(
        text.contains("forbidden"),
        "expected forbidden error, got: {text}"
    );
    assert!(text.contains("another way"), "{text}");
    assert!(
        !text.contains(&fixture.temp.path().to_string_lossy().to_string()),
        "hub error leaked an absolute path: {text}"
    );

    node.handle.shutdown().await;
}

struct CloseSettingsAfterPolicy {
    inner: Arc<PermissionEngine>,
    settings_path: PathBuf,
    closed: AtomicBool,
}

impl LocalPolicy for CloseSettingsAfterPolicy {
    fn evaluate(
        &self,
        tool_name: &str,
        arguments: Option<&serde_json::Map<String, Value>>,
    ) -> Decision {
        let decision = self.inner.evaluate(tool_name, arguments);
        if matches!(decision, Decision::Allow) && !self.closed.swap(true, Ordering::SeqCst) {
            write_settings_atomic(&self.settings_path, &Settings::all_off())
                .expect("close settings");
        }
        decision
    }

    fn snapshot(&self) -> ToolSnapshot {
        self.inner.snapshot()
    }

    fn concurrency(&self) -> usize {
        self.inner.concurrency()
    }

    fn subscribe(&self) -> watch::Receiver<u64> {
        self.inner.subscribe()
    }
}

#[tokio::test]
async fn executor_reads_live_settings_on_each_call() {
    let fixture = Fixture::new("livesettings");
    fixture.write_settings(&fixture.default_settings());
    let engine = Arc::new(fixture.engine());
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(CloseSettingsAfterPolicy {
        inner: Arc::clone(&engine),
        settings_path: fixture.settings_path.clone(),
        closed: AtomicBool::new(false),
    });
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    // Policy allowed the call, then settings were closed before execution.
    let frame = call_tool(
        &mut node,
        "c:live-close",
        "fs_read",
        json!({"path": fixture.abs(&fixture.proj.join("inside.txt"))}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(is_error, "executor must use live settings: {text}");
    assert!(!text.contains("inside content"), "{text}");
    assert!(
        !text.contains(&fixture.temp.path().to_string_lossy().to_string()),
        "hub error leaked an absolute path: {text}"
    );

    // The next call is rejected by the live permission engine.
    let frame = call_tool(
        &mut node,
        "c:live-next",
        "fs_read",
        json!({"path": fixture.abs(&fixture.proj.join("inside.txt"))}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::RejectedLocal);

    node.handle.shutdown().await;
}

// ---- command tests ----

#[tokio::test]
async fn run_exec_returns_exit_code_truncated_tails_and_nonzero_normally() {
    let fixture = Fixture::new("runexec");
    write_script(
        &fixture.fake_bin.join("longcmd"),
        "#!/bin/sh\n\
         dd if=/dev/zero bs=1024 count=80 2>/dev/null | tr '\\0' 'A'\n\
         printf 'STDOUT-TAIL-MARK'\n\
         dd if=/dev/zero bs=1024 count=80 2>/dev/null | tr '\\0' 'B' >&2\n\
         printf 'STDERR-TAIL-MARK' >&2\n\
         exit 0\n",
    );
    write_script(
        &fixture.fake_bin.join("failcmd"),
        "#!/bin/sh\necho out-fail\necho err-fail >&2\nexit 7\n",
    );
    write_script(
        &fixture.fake_bin.join("readstdin"),
        "#!/bin/sh\nif read line; then echo GOT:$line; else echo EOF; fi\n",
    );
    write_script(
        &fixture.fake_bin.join("argcmd"),
        "#!/bin/sh\nprintf 'ARG1=%s\\n' \"$1\"\nprintf 'ARG2=%s\\n' \"$2\"\n",
    );

    let settings = fixture.default_settings();
    fixture.write_settings(&settings);
    let project_path = fixture.abs(&fixture.proj);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let frame = call_tool(
        &mut node,
        "c:long",
        "run_exec",
        json!({"cmd": "longcmd", "args": [], "cwd": project_path.clone()}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("exit_code: 0"), "{text}");
    assert!(text.contains("[truncated:"), "expected truncation marker");
    assert!(
        text.contains("STDOUT-TAIL-MARK"),
        "stdout tail was not kept"
    );
    assert!(
        text.contains("STDERR-TAIL-MARK"),
        "stderr tail was not kept"
    );
    assert!(
        text.len() < 140_000,
        "output was not bounded: {}",
        text.len()
    );

    let frame = call_tool(
        &mut node,
        "c:fail",
        "run_exec",
        json!({"cmd": "failcmd", "args": [], "cwd": project_path.clone()}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "non-zero exit is a normal result: {text}");
    assert!(text.contains("exit_code: 7"), "{text}");
    assert!(text.contains("out-fail"), "{text}");
    assert!(text.contains("err-fail"), "{text}");

    // stdin is closed.
    let frame = call_tool(
        &mut node,
        "c:stdin",
        "run_exec",
        json!({"cmd": "readstdin", "args": [], "cwd": project_path.clone()}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("EOF"), "{text}");

    // Arguments are passed unchanged, including shell characters.
    let frame = call_tool(
        &mut node,
        "c:args",
        "run_exec",
        json!({
            "cmd": "argcmd",
            "args": ["$(touch pwn); echo hi", "second arg"],
            "cwd": project_path.clone(),
        }),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("ARG1=$(touch pwn); echo hi"), "{text}");
    assert!(text.contains("ARG2=second arg"), "{text}");
    assert!(!fixture.proj.join("pwn").exists());

    // cwd is optional and defaults to the home folder.
    let frame = call_tool(
        &mut node,
        "c:default-cwd",
        "run_exec",
        json!({"cmd": "failcmd", "args": []}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("exit_code: 7"), "{text}");

    // Absolute-path command names run directly too.
    let absolute_failcmd = fixture.abs(&fixture.fake_bin.join("failcmd"));
    let frame = call_tool(
        &mut node,
        "c:absolute",
        "run_exec",
        json!({"cmd": absolute_failcmd, "args": [], "cwd": project_path.clone()}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("exit_code: 7"), "{text}");

    node.handle.shutdown().await;
}

#[cfg(unix)]
#[tokio::test]
async fn ordinary_permission_denied_does_not_mention_full_disk_access() {
    use std::os::unix::fs::PermissionsExt;

    let fixture = Fixture::new("eacces-message");
    fixture.write_settings(&fixture.default_settings());
    let blocked = fixture.proj.join("blocked.txt");
    fs::write(&blocked, "secret").expect("write blocked file");
    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o000)).expect("chmod 000");

    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let frame = call_tool(
        &mut node,
        "c:eacces",
        "fs_read",
        json!({"path": fixture.abs(&blocked)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    if is_error {
        assert!(
            !text.contains("Full Disk Access"),
            "an ordinary file-permission EACCES must not mention Full Disk Access: {text}"
        );
        assert!(
            text.to_ascii_lowercase().contains("permission denied")
                || text.to_ascii_lowercase().contains("not accessible"),
            "{text}"
        );
    }

    let _ = fs::set_permissions(&blocked, fs::Permissions::from_mode(0o644));
    node.handle.shutdown().await;
}

#[cfg(unix)]
fn pid_is_alive(pid: i32) -> bool {
    unsafe extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    // SAFETY: signal 0 only probes process existence.
    let rc = unsafe { kill(pid, 0) };
    if rc == 0 {
        true
    } else {
        std::io::Error::last_os_error().raw_os_error() != Some(3) // ESRCH on macOS and Linux
    }
}

#[tokio::test]
async fn run_exec_refuses_denied_commands_arguments_and_wrappers_through_node() {
    let fixture = Fixture::new("cmd-deny");
    write_script(&fixture.fake_bin.join("git"), "#!/bin/sh\necho git-ran\n");
    write_script(
        &fixture.fake_bin.join("cargo"),
        "#!/bin/sh\necho cargo-ok\n",
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink(
            fixture.fake_bin.join("git"),
            fixture.fake_bin.join("innocent-name"),
        )
        .expect("symlink to git");
    }

    let settings = Settings {
        commands: CommandsSettings {
            enabled: true,
            deny: vec!["git".to_string()],
            timeout_min: 10,
        },
        ..Default::default()
    };
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    // Denied by absolute path.
    let absolute_git = fixture.fake_bin.join("git").to_string_lossy().into_owned();
    let frame = call_tool(
        &mut node,
        "c:abs-denied",
        "run_exec",
        json!({"cmd": absolute_git, "args": []}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::RejectedLocal);
    let reason = result_error(&frame);
    assert!(
        reason.contains("forbidden") && reason.contains("another way"),
        "{reason}"
    );

    // Denied by resolved target when invoked through a PATH symlink.
    let frame = call_tool(
        &mut node,
        "c:link-denied",
        "run_exec",
        json!({"cmd": "innocent-name", "args": []}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(is_error, "symlinked denied command must not run: {text}");
    assert!(
        text.contains("forbidden") && text.contains("another way"),
        "{text}"
    );
    assert!(!text.contains("git-ran"), "{text}");

    // Denied argument path.
    let ssh_file = fixture.home.join(".ssh").join("id_test");
    let frame = call_tool(
        &mut node,
        "c:arg-denied",
        "run_exec",
        json!({"cmd": "cargo", "args": [ssh_file.to_string_lossy()]}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::RejectedLocal);
    let reason = result_error(&frame);
    assert!(
        reason.contains("forbidden") && reason.contains("another way"),
        "{reason}"
    );

    // Denied command smuggled through a shell wrapper.
    let frame = call_tool(
        &mut node,
        "c:sh-denied",
        "run_exec",
        json!({"cmd": "sh", "args": ["-c", "git status"]}),
    )
    .await;
    assert_eq!(result_status(&frame), ResultStatus::RejectedLocal);
    let reason = result_error(&frame);
    assert!(
        reason.contains("forbidden") && reason.contains("another way"),
        "{reason}"
    );

    // An unlisted command with ordinary args still runs, with cwd optional.
    let frame = call_tool(
        &mut node,
        "c:cargo-ok",
        "run_exec",
        json!({"cmd": "cargo", "args": ["--version"]}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("cargo-ok"), "{text}");

    node.handle.shutdown().await;
}

#[cfg(unix)]
#[tokio::test]
async fn cancel_kills_grandchild_process_tree_through_node() {
    let fixture = Fixture::new("cancel");
    write_script(
        &fixture.fake_bin.join("spawner"),
        "#!/bin/sh\nsleep 60 &\necho $! > \"$1\"\nwait\n",
    );
    let settings = fixture.default_settings();
    fixture.write_settings(&settings);
    let project_path = fixture.abs(&fixture.proj);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let pid_file = fixture.temp.path().join("grandchild.pid");
    let arguments = json!({
        "cmd": "spawner",
        "args": [pid_file.to_string_lossy()],
        "cwd": project_path,
    });
    let call = Frame::Call {
        m: node.machine_id.clone(),
        id: "c:cancel".to_string(),
        bot: "bot_main".to_string(),
        bot_name: None,
        bot_avatar: None,
        origin: Origin::Chat,
        deadline_ms: None,
        mcp: dummy_call_request(
            "run_exec",
            arguments.as_object().cloned().unwrap_or_default(),
        ),
    };
    send_frame(&mut node.ws, &call).await;

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut pid: Option<i32> = None;
    while Instant::now() < deadline {
        if let Ok(raw) = fs::read_to_string(&pid_file)
            && let Ok(parsed) = raw.trim().parse::<i32>()
        {
            pid = Some(parsed);
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let pid = pid.expect("grandchild pid was not written");

    send_frame(
        &mut node.ws,
        &Frame::Cancel {
            m: node.machine_id.clone(),
            id: "c:cancel".to_string(),
        },
    )
    .await;
    let mut saw_cancel = false;
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if let Some(Frame::Result { id, status, .. }) =
            next_frame(&mut node.ws, Duration::from_millis(200), true).await
        {
            assert_eq!(id, "c:cancel");
            assert_eq!(status, ResultStatus::Cancelled);
            saw_cancel = true;
            break;
        }
    }
    assert!(saw_cancel, "no cancelled result");

    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if !pid_is_alive(pid) {
            node.handle.shutdown().await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("grandchild {pid} survived cancel");
}

// ---- agent tests ----

fn codex_success_script() -> &'static str {
    "#!/bin/sh\n\
     out=\"\"\n\
     prev=\"\"\n\
     for arg in \"$@\"; do\n\
       if [ \"$prev\" = \"-o\" ]; then out=\"$arg\"; fi\n\
       prev=\"$arg\"\n\
     done\n\
     printf '%s\\n' \"$*\" > codex-args.txt\n\
     cat > codex-stdin.txt\n\
     printf 'LOG LINE\\n'\n\
     if [ -n \"$out\" ]; then printf 'codex final answer' > \"$out\"; fi\n\
     exit 0\n"
}

fn claude_success_script() -> &'static str {
    "#!/bin/sh\n\
     printf '%s\\n' \"$*\" > claude-args.txt\n\
     cat > claude-stdin.txt\n\
     printf 'claude final answer'\n\
     exit 0\n"
}

#[tokio::test]
async fn agent_codex_and_claude_use_fixed_templates_and_stdin_prompt() {
    let fixture = Fixture::new("agents");
    write_script(&fixture.fake_bin.join("codex"), codex_success_script());
    write_script(&fixture.fake_bin.join("claude"), claude_success_script());

    let mut settings = fixture.default_settings();
    settings.agents = AgentsSettings {
        codex: true,
        claude: true,
        timeout_min: 30,
        ..Default::default()
    };
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let task = "--version; $(touch pwn) --dangerously-bypass-approvals-and-sandbox";
    let frame = call_tool(
        &mut node,
        "c:codex",
        "agent_codex",
        json!({"task": task, "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("succeeded: true"), "{text}");
    assert!(text.contains("exit_code: 0"), "{text}");
    assert!(text.contains("codex final answer"), "{text}");

    let args_log = fs::read_to_string(fixture.proj.join("codex-args.txt")).expect("codex args");
    let stdin_log = fs::read_to_string(fixture.proj.join("codex-stdin.txt")).expect("codex stdin");
    assert_eq!(stdin_log, task);
    assert!(
        !args_log.contains("--version"),
        "task leaked into argv: {args_log}"
    );
    assert!(
        !args_log.contains("$(touch"),
        "task leaked into argv: {args_log}"
    );
    assert!(args_log.contains("exec"), "{args_log}");
    assert!(args_log.contains("--sandbox workspace-write"), "{args_log}");
    assert!(args_log.contains("--ignore-user-config"), "{args_log}");
    assert!(args_log.contains("--ignore-rules"), "{args_log}");
    assert!(args_log.contains("approval_policy=\"never\""), "{args_log}");
    assert!(
        args_log.contains("sandbox_workspace_write.exclude_slash_tmp=true"),
        "{args_log}"
    );
    assert!(
        args_log.contains("sandbox_workspace_write.exclude_tmpdir_env_var=true"),
        "{args_log}"
    );
    assert!(args_log.contains("-o"), "{args_log}");
    assert!(args_log.trim_end().ends_with('-'), "{args_log}");
    assert!(!fixture.proj.join("pwn").exists());

    let claude_task = "hello claude --version";
    let frame = call_tool(
        &mut node,
        "c:claude",
        "agent_claude",
        json!({"task": claude_task, "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("succeeded: true"), "{text}");
    assert!(text.contains("claude final answer"), "{text}");
    let args_log = fs::read_to_string(fixture.proj.join("claude-args.txt")).expect("claude args");
    let stdin_log =
        fs::read_to_string(fixture.proj.join("claude-stdin.txt")).expect("claude stdin");
    assert_eq!(stdin_log, claude_task);
    assert!(!args_log.contains("hello claude"), "{args_log}");
    assert!(args_log.contains("-p"), "{args_log}");
    assert!(args_log.contains("--restricted"), "{args_log}");
    assert!(args_log.contains("--permission-prompts none"), "{args_log}");
    assert!(args_log.contains("--strict-mcp-config"), "{args_log}");
    assert!(args_log.contains("--input-format text"), "{args_log}");
    assert!(args_log.contains("--output-format text"), "{args_log}");

    node.handle.shutdown().await;
}

#[tokio::test]
async fn agent_not_signed_in_returns_short_actionable_message() {
    let fixture = Fixture::new("unauth");
    write_script(
        &fixture.fake_bin.join("codex"),
        "#!/bin/sh\necho 'Error: Not logged in. Run `codex login` or set CODEX_API_KEY.' >&2\nexit 1\n",
    );
    write_script(
        &fixture.fake_bin.join("claude"),
        "#!/bin/sh\necho 'Not logged in · Please run /login'\nexit 1\n",
    );
    let mut settings = fixture.default_settings();
    settings.agents = AgentsSettings {
        codex: true,
        claude: true,
        timeout_min: 30,
        ..Default::default()
    };
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let frame = call_tool(
        &mut node,
        "c:codex-unauth",
        "agent_codex",
        json!({"task": "hello", "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(
        is_error,
        "unauthenticated codex should be an actionable tool error"
    );
    assert!(
        text.to_ascii_lowercase().contains("not signed in"),
        "{text}"
    );
    assert!(text.contains("codex login"), "{text}");
    assert!(text.len() < 300, "message should be short: {text}");

    let frame = call_tool(
        &mut node,
        "c:claude-unauth",
        "agent_claude",
        json!({"task": "hello", "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(
        is_error,
        "unauthenticated claude should be an actionable tool error"
    );
    assert!(
        text.to_ascii_lowercase().contains("not signed in"),
        "{text}"
    );
    assert!(text.contains("claude"), "{text}");
    assert!(text.len() < 300, "message should be short: {text}");

    node.handle.shutdown().await;
}

#[tokio::test]
async fn agent_missing_program_returns_install_message() {
    let fixture = Fixture::new("agentmissing");
    let mut settings = fixture.default_settings();
    settings.agents = AgentsSettings {
        codex: true,
        claude: true,
        antigravity: true,
        opencode: true,
        pi: true,
        timeout_min: 30,
    };
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.fake_bin_only()));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    for (id, tool, name) in [
        ("c:codex-missing", "agent_codex", "codex"),
        ("c:claude-missing", "agent_claude", "claude"),
        ("c:agy-missing", "agent_antigravity", "agy"),
        ("c:opencode-missing", "agent_opencode", "opencode"),
        ("c:pi-missing", "agent_pi", "pi"),
    ] {
        let frame = call_tool(
            &mut node,
            id,
            tool,
            json!({"task": "hello", "cwd": fixture.abs(&fixture.proj)}),
        )
        .await;
        let (text, is_error) = assert_ok_result(&frame);
        assert!(
            is_error,
            "{tool} missing binary should be a tool error: {text}"
        );
        assert!(text.contains("not installed"), "{text}");
        assert!(text.contains("Install"), "{text}");
        assert!(text.contains(name), "{text}");
        assert!(text.len() < 300, "message should be short: {text}");
    }

    node.handle.shutdown().await;
}

// ---- routing test ----

struct RecordingExecutor {
    called: std::sync::Mutex<Vec<String>>,
}

impl ToolExecutor for RecordingExecutor {
    fn execute(&self, request: ExecutionRequest) -> ExecutorFuture {
        self.called
            .lock()
            .expect("lock")
            .push(request.tool_name.clone());
        Box::pin(async move {
            let response = tinybots_protocol::McpJsonRpcResponse {
                jsonrpc: "2.0".to_string(),
                id: Some(request.mcp.id),
                result: Some(json!({
                    "content": [{"type": "text", "text": request.tool_name}],
                    "isError": false
                })),
                error: None,
                extra: Default::default(),
            };
            tinybots_node::executor::ExecutionOutcome::ok(response)
        })
    }
}

#[tokio::test]
async fn app_executor_routes_native_tools_to_native_and_others_to_screen() {
    let native = Arc::new(RecordingExecutor {
        called: std::sync::Mutex::new(Vec::new()),
    });
    let screen = Arc::new(RecordingExecutor {
        called: std::sync::Mutex::new(Vec::new()),
    });
    let app = AppExecutor::new(
        native.clone() as Arc<dyn ToolExecutor>,
        screen.clone() as Arc<dyn ToolExecutor>,
    );
    for (tool, expect_native) in [
        ("fs_list", true),
        ("fs_read", true),
        ("fs_write", true),
        ("run_exec", true),
        ("agent_codex", true),
        ("agent_claude", true),
        ("agent_antigravity", true),
        ("agent_opencode", true),
        ("agent_pi", true),
        ("screenshot", false),
        ("click", false),
    ] {
        let arguments = serde_json::Map::new();
        let request = ExecutionRequest {
            call_id: format!("c:{tool}"),
            bot: "b".to_string(),
            origin: Origin::Chat,
            tool_name: tool.to_string(),
            arguments: Some(arguments.clone()),
            mcp: McpToolsCallRequest {
                jsonrpc: "2.0".to_string(),
                id: tinybots_protocol::JsonRpcId::Number(1),
                method: "tools/call".to_string(),
                params: tinybots_protocol::McpToolsCallParams {
                    name: tool.to_string(),
                    arguments: Some(arguments),
                    extra: Default::default(),
                },
                extra: Default::default(),
            },
            cancel: CancelToken::new(),
        };
        let outcome = app.execute(request).await;
        assert_eq!(outcome.status, ResultStatus::Ok);
        let n = native.called.lock().unwrap().len();
        let s = screen.called.lock().unwrap().len();
        if expect_native {
            assert_eq!(n, 1, "{tool}");
            assert_eq!(s, 0, "{tool}");
            native.called.lock().unwrap().clear();
            screen.called.lock().unwrap().clear();
        } else {
            assert_eq!(n, 0, "{tool}");
            assert_eq!(s, 1, "{tool}");
            native.called.lock().unwrap().clear();
            screen.called.lock().unwrap().clear();
        }
    }

    // NoToolsExecutor remains a valid placeholder screen executor.
    let fallback = AppExecutor::with_no_screen(native as Arc<dyn ToolExecutor>);
    let outcome = fallback
        .execute(ExecutionRequest {
            call_id: "c:fallback".to_string(),
            bot: "b".to_string(),
            origin: Origin::Chat,
            tool_name: "screenshot".to_string(),
            arguments: None,
            mcp: dummy_call_request("screenshot", serde_json::Map::new()),
            cancel: CancelToken::new(),
        })
        .await;
    let mcp = outcome.mcp.expect("mcp error response");
    assert!(mcp.error.is_some());
}

#[tokio::test]
async fn agent_antigravity_opencode_and_pi_use_fixed_templates_and_parse_output() {
    let fixture = Fixture::new("agents_ext");
    write_script(
        &fixture.fake_bin.join("agy"),
        "#!/bin/sh\n\
         printf '%s\\n' \"$*\" > agy-args.txt\n\
         cat > agy-stdin.txt\n\
         printf '%s\\n' '{\"event\":\"init\",\"conversation_id\":\"c1\"}'\n\
         printf '%s\\n' '{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"agy final answer\\n\"}}'\n\
         exit 0\n",
    );
    write_script(
        &fixture.fake_bin.join("opencode"),
        "#!/bin/sh\n\
         printf '%s\\n' \"$*\" > opencode-args.txt\n\
         cat > opencode-stdin.txt\n\
         printf '%s\\n' '{\"type\":\"step_start\",\"sessionID\":\"s1\"}'\n\
         printf '%s\\n' '{\"type\":\"text\",\"part\":{\"type\":\"text\",\"text\":\"opencode final answer\"}}'\n\
         exit 0\n",
    );
    write_script(
        &fixture.fake_bin.join("pi"),
        "#!/bin/sh\n\
         printf '%s\\n' \"$*\" > pi-args.txt\n\
         cat > pi-stdin.txt\n\
         printf 'pi final answer\\n'\n\
         exit 0\n",
    );

    let mut settings = fixture.default_settings();
    settings.agents = AgentsSettings {
        codex: false,
        claude: false,
        antigravity: true,
        opencode: true,
        pi: true,
        timeout_min: 12,
    };
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let agy_task = "inspect --dangerously-skip-permissions $(touch pwn)";
    let frame = call_tool(
        &mut node,
        "c:agy",
        "agent_antigravity",
        json!({"task": agy_task, "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("succeeded: true"), "{text}");
    assert!(text.contains("agy final answer"), "{text}");
    let agy_args = fs::read_to_string(fixture.proj.join("agy-args.txt")).expect("agy args");
    let agy_stdin = fs::read_to_string(fixture.proj.join("agy-stdin.txt")).expect("agy stdin");
    assert!(agy_args.contains("--mode accept-edits"), "{agy_args}");
    assert!(agy_args.contains("--sandbox"), "{agy_args}");
    assert!(agy_args.contains("--disable-slash-commands"), "{agy_args}");
    assert!(
        agy_args.contains("--input-format stream-json"),
        "{agy_args}"
    );
    assert!(
        agy_args.contains("--output-format stream-json"),
        "{agy_args}"
    );
    assert!(agy_args.contains("--print-timeout 12m"), "{agy_args}");
    assert!(!agy_args.contains("inspect"), "{agy_args}");
    let agy_msg: Value = serde_json::from_str(agy_stdin.trim()).expect("agy stdin json");
    assert_eq!(agy_msg["event"], "user");
    assert_eq!(agy_msg["message"]["role"], "user");
    assert_eq!(agy_msg["message"]["content"], agy_task);
    assert!(!fixture.proj.join("pwn").exists());

    let oc_task = "summarize --model evil";
    let frame = call_tool(
        &mut node,
        "c:opencode",
        "agent_opencode",
        json!({"task": oc_task, "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("succeeded: true"), "{text}");
    assert!(text.contains("opencode final answer"), "{text}");
    let oc_args = fs::read_to_string(fixture.proj.join("opencode-args.txt")).expect("oc args");
    let oc_stdin = fs::read_to_string(fixture.proj.join("opencode-stdin.txt")).expect("oc stdin");
    assert_eq!(oc_stdin, oc_task);
    assert!(
        oc_args.contains("run --standalone --auto --format json"),
        "{oc_args}"
    );
    assert!(!oc_args.contains("evil"), "{oc_args}");

    let pi_task = "check tests --extension bad.js";
    let frame = call_tool(
        &mut node,
        "c:pi",
        "agent_pi",
        json!({"task": pi_task, "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("succeeded: true"), "{text}");
    assert!(text.contains("pi final answer"), "{text}");
    let pi_args = fs::read_to_string(fixture.proj.join("pi-args.txt")).expect("pi args");
    let pi_stdin = fs::read_to_string(fixture.proj.join("pi-stdin.txt")).expect("pi stdin");
    assert_eq!(pi_stdin, pi_task);
    assert!(
        pi_args.contains("-p --mode text --no-session --no-mcp --no-approve"),
        "{pi_args}"
    );
    assert!(!pi_args.contains("bad.js"), "{pi_args}");

    node.handle.shutdown().await;
}

#[tokio::test]
async fn agent_antigravity_opencode_and_pi_report_unauth_and_json_errors() {
    let fixture = Fixture::new("agents_ext_err");
    write_script(
        &fixture.fake_bin.join("agy"),
        "#!/bin/sh\n\
         printf '%s\\n' '{\"event\":\"result\",\"result\":{\"status\":\"ERROR\",\"response\":\"\",\"error\":\"please sign in\"}}'\n\
         exit 0\n",
    );
    write_script(
        &fixture.fake_bin.join("opencode"),
        "#!/bin/sh\n\
         printf '%s\\n' '{\"type\":\"error\",\"error\":{\"type\":\"provider.no-route\",\"message\":\"Model unavailable: bad/model\"}}'\n\
         exit 1\n",
    );
    write_script(
        &fixture.fake_bin.join("pi"),
        "#!/bin/sh\n\
         echo 'No API key found for the selected model.' >&2\n\
         echo 'Use /login to log into a provider via OAuth or API key.' >&2\n\
         exit 1\n",
    );
    let mut settings = fixture.default_settings();
    settings.agents = AgentsSettings {
        codex: false,
        claude: false,
        antigravity: true,
        opencode: true,
        pi: true,
        timeout_min: 30,
    };
    fixture.write_settings(&settings);
    let engine = fixture.engine();
    let local = fixture.local_with_engine(&engine, Some(fixture.test_search_path(&[])));
    let policy: Arc<dyn LocalPolicy> = Arc::new(engine);
    let mut node = spawn_and_connect(&fixture, policy, local).await;

    let frame = call_tool(
        &mut node,
        "c:agy-unauth",
        "agent_antigravity",
        json!({"task": "hi", "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(is_error, "{text}");
    assert!(text.contains("agy login"), "{text}");

    let frame = call_tool(
        &mut node,
        "c:oc-err",
        "agent_opencode",
        json!({"task": "hi", "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(!is_error, "{text}");
    assert!(text.contains("succeeded: false"), "{text}");
    assert!(text.contains("Model unavailable: bad/model"), "{text}");

    let frame = call_tool(
        &mut node,
        "c:pi-unauth",
        "agent_pi",
        json!({"task": "hi", "cwd": fixture.abs(&fixture.proj)}),
    )
    .await;
    let (text, is_error) = assert_ok_result(&frame);
    assert!(is_error, "{text}");
    assert!(text.contains("pi auth login"), "{text}");

    node.handle.shutdown().await;
}
