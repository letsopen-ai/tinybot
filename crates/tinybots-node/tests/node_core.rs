//! Integration tests for the desktop node core against a local fake Hub.
//! Every socket is loopback; no OS keychain, config directory or public network is touched.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tinybots_node::audit::AuditLog;
use tinybots_node::client::{NodeConfig, NodeHandle, dummy_call_request, sample_tool, spawn_node};
use tinybots_node::clock::SystemClock;
use tinybots_node::default_policy::DenyAllPolicy;
use tinybots_node::executor::{
    CancelToken, ExecutionOutcome, ExecutionRequest, ExecutorFuture, NoToolsExecutor, ToolExecutor,
};
use tinybots_node::identity::{KeyStore, MemoryKeyStore, NodeIdentity, compute_tools_hash};
use tinybots_node::notify::{ActivityNotice, ActivityNotifier, NoopNotifier, Notifier};
use tinybots_node::permissions::engine::{EngineOptions, PermissionEngine};
use tinybots_node::permissions::settings::{Settings, write_settings_atomic};
use tinybots_node::policy::{Decision, LocalPolicy, ToolSnapshot};
use tinybots_node::proxy::ProxyMode;
use tinybots_node::remote_update::{Capability, UpdateLink};
use tinybots_protocol::{
    Frame, McpJsonRpcResponse, Origin, Platform, ResultStatus, ToolDescriptor, ToolKind,
    UpdatePhase,
};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::accept_async;
use tokio_tungstenite::tungstenite::Message;

// ---- test policy ----

struct PolicyState {
    tools: Vec<ToolDescriptor>,
    concurrency: usize,
}

struct TestPolicy {
    state: StdMutex<PolicyState>,
    version: AtomicU64,
    version_tx: watch::Sender<u64>,
}

impl TestPolicy {
    fn new(tools: Vec<ToolDescriptor>, concurrency: usize) -> Arc<Self> {
        let (version_tx, _rx) = watch::channel(0);
        Arc::new(Self {
            state: StdMutex::new(PolicyState { tools, concurrency }),
            version: AtomicU64::new(0),
            version_tx,
        })
    }

    fn set_tools(&self, tools: Vec<ToolDescriptor>) {
        self.state.lock().expect("policy lock").tools = tools;
        self.notify();
    }

    fn notify(&self) {
        let next = self.version.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = self.version_tx.send(next);
    }
}

impl LocalPolicy for TestPolicy {
    fn evaluate(
        &self,
        tool_name: &str,
        _arguments: Option<&serde_json::Map<String, Value>>,
    ) -> Decision {
        let state = self.state.lock().expect("policy lock");
        if state.tools.iter().any(|t| t.def.name == tool_name) {
            Decision::Allow
        } else {
            Decision::Reject {
                reason: format!("Tool '{tool_name}' is not open in local settings"),
            }
        }
    }

    fn snapshot(&self) -> ToolSnapshot {
        let state = self.state.lock().expect("policy lock");
        let tools = state.tools.clone();
        ToolSnapshot {
            tools_hash: compute_tools_hash(&tools),
            tools,
        }
    }

    fn concurrency(&self) -> usize {
        self.state.lock().expect("policy lock").concurrency
    }

    fn subscribe(&self) -> watch::Receiver<u64> {
        self.version_tx.subscribe()
    }
}

// ---- test executor ----

#[derive(Clone, Default)]
struct TestExecutor {
    calls: Arc<AtomicUsize>,
    cancelled: Arc<AtomicUsize>,
    seen: Arc<StdMutex<Vec<String>>>,
}

impl TestExecutor {
    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    fn cancelled(&self) -> usize {
        self.cancelled.load(Ordering::SeqCst)
    }
}

impl ToolExecutor for TestExecutor {
    fn execute(&self, request: ExecutionRequest) -> ExecutorFuture {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut seen) = self.seen.lock() {
            seen.push(request.call_id.clone());
        }
        let cancelled = Arc::clone(&self.cancelled);
        Box::pin(async move {
            let args = request.arguments.clone().unwrap_or_default();
            if let Some(ms) = args.get("sleep_ms").and_then(Value::as_u64) {
                let sleep = tokio::time::sleep(Duration::from_millis(ms));
                tokio::pin!(sleep);
                tokio::select! {
                    _ = &mut sleep => {}
                    _ = request.cancel.cancelled() => {
                        cancelled.fetch_add(1, Ordering::SeqCst);
                        return ExecutionOutcome::error(ResultStatus::Cancelled, "cancelled by executor");
                    }
                }
            }
            if let Some(raw_bytes) = args.get("screenshot_bytes").and_then(Value::as_u64) {
                let b64_len = (raw_bytes as usize).div_ceil(3) * 4;
                let data = "A".repeat(b64_len);
                let response = McpJsonRpcResponse {
                    jsonrpc: "2.0".to_string(),
                    id: Some(request.mcp.id.clone()),
                    result: Some(json!({
                        "content": [{
                            "type": "image",
                            "mimeType": "image/png",
                            "data": data,
                        }],
                        "isError": false
                    })),
                    error: None,
                    extra: Default::default(),
                };
                return ExecutionOutcome::ok(response);
            }
            let response = McpJsonRpcResponse {
                jsonrpc: "2.0".to_string(),
                id: Some(request.mcp.id.clone()),
                result: Some(json!({
                    "content": [{
                        "type": "text",
                        "text": format!("ok:{}:{}", request.tool_name, Value::Object(args))
                    }],
                    "isError": false
                })),
                error: None,
                extra: Default::default(),
            };
            ExecutionOutcome::ok(response)
        })
    }
}

// ---- fake Hub helpers ----

fn click_tool() -> ToolDescriptor {
    sample_tool("click", "click screen", ToolKind::Screen, false)
}

fn type_tool() -> ToolDescriptor {
    sample_tool("type", "type text", ToolKind::Screen, false)
}

fn thread_audit(dir: &tempfile::TempDir) -> Arc<AuditLog> {
    Arc::new(AuditLog::new(
        dir.path().join("audit.jsonl"),
        Arc::new(SystemClock),
    ))
}

#[allow(clippy::too_many_arguments)]
fn spawn_test_node(
    machine_id: &str,
    ws_url: String,
    identity: NodeIdentity,
    policy: Arc<dyn LocalPolicy>,
    executor: Arc<dyn ToolExecutor>,
    key_store: Arc<dyn KeyStore>,
    audit: Arc<AuditLog>,
    tune: impl FnOnce(&mut NodeConfig),
) -> NodeHandle {
    let mut config = NodeConfig::new(machine_id, "hub_main", Platform::Macos, ws_url);
    config.proxy_mode = ProxyMode::Direct;
    config.reconnect_initial_backoff = Duration::from_millis(30);
    config.reconnect_max_backoff = Duration::from_millis(120);
    config.connect_timeout = Duration::from_secs(3);
    config.handshake_timeout = Duration::from_secs(3);
    tune(&mut config);
    spawn_node(
        config,
        identity,
        policy,
        executor,
        audit,
        key_store,
        Arc::new(ActivityNotifier::new(
            Arc::new(SystemClock),
            Arc::new(NoopNotifier),
        )),
    )
}

#[allow(clippy::too_many_arguments)]
fn spawn_test_node_with_notices(
    machine_id: &str,
    ws_url: String,
    identity: NodeIdentity,
    policy: Arc<dyn LocalPolicy>,
    executor: Arc<dyn ToolExecutor>,
    key_store: Arc<dyn KeyStore>,
    audit: Arc<AuditLog>,
    notices: Arc<ActivityNotifier>,
    tune: impl FnOnce(&mut NodeConfig),
) -> NodeHandle {
    let mut config = NodeConfig::new(machine_id, "hub_main", Platform::Macos, ws_url);
    config.proxy_mode = ProxyMode::Direct;
    config.reconnect_initial_backoff = Duration::from_millis(30);
    config.reconnect_max_backoff = Duration::from_millis(120);
    config.connect_timeout = Duration::from_secs(3);
    config.handshake_timeout = Duration::from_secs(3);
    tune(&mut config);
    spawn_node(
        config, identity, policy, executor, audit, key_store, notices,
    )
}

async fn send_frame<S>(ws: &mut WebSocketStream<S>, frame: &Frame)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let json = frame.to_json_string().expect("serialize frame");
    ws.send(Message::Text(json.into())).await.expect("send");
}

async fn next_frame<S>(
    ws: &mut WebSocketStream<S>,
    timeout: Duration,
    auto_pong: bool,
) -> Option<Frame>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return None;
        }
        match tokio::time::timeout(remaining, ws.next()).await {
            Err(_) => return None,
            Ok(None) => return None,
            Ok(Some(Err(_))) => return None,
            Ok(Some(Ok(Message::Close(_)))) => return None,
            Ok(Some(Ok(Message::Ping(payload)))) => {
                if auto_pong {
                    let _ = ws.send(Message::Pong(payload)).await;
                }
            }
            Ok(Some(Ok(Message::Text(text)))) => {
                let Ok(frame) = Frame::from_json_str(&text) else {
                    continue;
                };
                match frame {
                    Frame::Ping { ts } => {
                        if auto_pong {
                            let pong = Frame::Pong { ts }.to_json_string().expect("pong");
                            let _ = ws.send(Message::Text(pong.into())).await;
                        }
                    }
                    Frame::Pong { .. } => {}
                    other => return Some(other),
                }
            }
            Ok(Some(Ok(_))) => {}
        }
    }
}

async fn next_any_frame<S>(ws: &mut WebSocketStream<S>, timeout: Duration) -> Option<Frame>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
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
                    return Some(frame);
                }
            }
            Ok(Some(Ok(_))) => {}
        }
    }
}

async fn accept_and_handshake(
    listener: &TcpListener,
    machine_id: &str,
    hub_id: &str,
    identity: &NodeIdentity,
    nonce: &str,
) -> (WebSocketStream<TcpStream>, Frame) {
    let (tcp, _) = tokio::time::timeout(Duration::from_secs(3), listener.accept())
        .await
        .expect("accept timed out")
        .expect("accept");
    let mut ws = accept_async(tcp).await.expect("websocket accept");

    let hello = tokio::time::timeout(Duration::from_secs(2), ws.next())
        .await
        .expect("hello timeout")
        .expect("hello item")
        .expect("hello ok");
    let Message::Text(hello_text) = hello else {
        panic!("expected hello text frame");
    };
    let hello_frame = Frame::from_json_str(&hello_text).expect("hello frame");
    match &hello_frame {
        Frame::Hello {
            m,
            hub_id: got_hub,
            platform,
            node_version,
        } => {
            assert_eq!(m, machine_id);
            assert_eq!(got_hub, hub_id);
            assert_eq!(*platform, Platform::Macos);
            assert!(!node_version.is_empty());
        }
        other => panic!("expected hello, got {other:?}"),
    }

    send_frame(
        &mut ws,
        &Frame::Challenge {
            nonce: nonce.to_string(),
        },
    )
    .await;
    let auth = next_frame(&mut ws, Duration::from_secs(2), false)
        .await
        .expect("auth frame");
    let Frame::Auth { sig } = auth else {
        panic!("expected auth, got {auth:?}");
    };
    assert!(
        identity.verify_challenge(nonce, machine_id, hub_id, &sig),
        "node signature did not verify"
    );
    let status = next_frame(&mut ws, Duration::from_secs(2), false)
        .await
        .expect("initial status");
    assert!(
        matches!(status, Frame::Status { .. }),
        "expected status, got {status:?}"
    );
    (ws, status)
}

async fn wait_connect_count(handle: &NodeHandle, expected: u64) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if handle.metrics.connect_count.load(Ordering::SeqCst) >= expected {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("node did not reach connect_count {expected}");
}

async fn wait_connected_metric(handle: &NodeHandle) {
    wait_connect_count(handle, 1).await;
}

async fn wait_until(mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if condition() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("condition was not met before timeout");
}

fn call_frame(machine_id: &str, id: &str, tool: &str, args: Value) -> Frame {
    let map = args.as_object().cloned().unwrap_or_default();
    Frame::Call {
        m: machine_id.to_string(),
        id: id.to_string(),
        bot: "bot_main".to_string(),
        bot_name: None,
        bot_avatar: None,
        origin: Origin::Chat,
        deadline_ms: None,
        mcp: dummy_call_request(tool, map),
    }
}

fn call_frame_with_deadline(
    machine_id: &str,
    id: &str,
    tool: &str,
    args: Value,
    deadline_ms: u64,
) -> Frame {
    let map = args.as_object().cloned().unwrap_or_default();
    Frame::Call {
        m: machine_id.to_string(),
        id: id.to_string(),
        bot: "bot_main".to_string(),
        bot_name: None,
        bot_avatar: None,
        origin: Origin::Chat,
        deadline_ms: Some(deadline_ms),
        mcp: dummy_call_request(tool, map),
    }
}

// ---- tests ----

#[tokio::test]
async fn bad_machine_id_is_rejected_without_execution_and_connection_drops() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        send_frame(
            &mut ws,
            &call_frame("m_other", "run:bad", "click", json!({})),
        )
        .await;
        // Node must drop the connection instead of executing or replying.
        let mut saw_result = false;
        while let Some(frame) = next_frame(&mut ws, Duration::from_millis(300), true).await {
            if matches!(frame, Frame::Result { .. }) {
                saw_result = true;
            }
        }
        assert!(!saw_result, "wrong-machine call must not get a result");
        // Node reconnects after dropping the forged connection.
        let (_ws2, status2) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n2").await;
        assert!(matches!(status2, Frame::Status { .. }));
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |_| {},
    );

    wait_connected_metric(&handle).await;
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if handle.metrics.security_rejections.load(Ordering::SeqCst) >= 1
            && handle.metrics.connect_count.load(Ordering::SeqCst) >= 2
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(handle.metrics.security_rejections.load(Ordering::SeqCst) >= 1);
    assert!(handle.metrics.connect_count.load(Ordering::SeqCst) >= 2);
    assert_eq!(executor.calls(), 0);
    handle.shutdown().await;
    let _ = tokio::time::timeout(Duration::from_secs(2), server).await;
}

#[tokio::test]
async fn unknown_and_wrong_direction_frames_are_rejected_then_valid_call_runs() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        // Unknown frame type.
        ws.send(Message::Text(
            r#"{"t":"settings_update","m":"m_self","enabled":true}"#.into(),
        ))
        .await
        .expect("send unknown");
        // Valid frame but node->hub direction.
        send_frame(
            &mut ws,
            &Frame::Status {
                m: "m_self".to_string(),
                paused: false,
                tools_hash: "sha256:x".to_string(),
                tools: Vec::new(),
            },
        )
        .await;
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:ok", "click", json!({"x": 1})),
        )
        .await;
        let result = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("result");
        match result {
            Frame::Result {
                id, status, mcp, ..
            } => {
                assert_eq!(id, "run:ok");
                assert_eq!(status, ResultStatus::Ok);
                assert!(mcp.is_some());
            }
            other => panic!("unexpected frame {other:?}"),
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |cfg| {
            cfg.idle_heartbeat = Duration::from_secs(30);
            cfg.active_heartbeat = Duration::from_secs(30);
        },
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert!(handle.metrics.security_rejections.load(Ordering::SeqCst) >= 2);
    assert_eq!(executor.calls(), 1);
    handle.shutdown().await;
}

#[tokio::test]
async fn default_policy_rejects_and_logs_truncated_arguments() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, status) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        match status {
            Frame::Status {
                tools, tools_hash, ..
            } => {
                assert!(tools.is_empty());
                assert!(tools_hash.starts_with("sha256:"));
            }
            other => panic!("unexpected status {other:?}"),
        }
        let long_text = "汉🙂".repeat(300);
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:reject", "click", json!({"text": long_text})),
        )
        .await;
        let result = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("rejected result");
        match result {
            Frame::Result {
                id, status, error, ..
            } => {
                assert_eq!(id, "run:reject");
                assert_eq!(status, ResultStatus::RejectedLocal);
                assert!(error.unwrap_or_default().contains("denies all"));
            }
            other => panic!("unexpected frame {other:?}"),
        }
        // Fresh status follows a local rejection.
        let status2 = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("fresh status");
        assert!(matches!(status2, Frame::Status { .. }));
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        Arc::new(DenyAllPolicy::new()),
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit.clone(),
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 0);

    let records = audit.read_all().expect("audit read");
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].local_decision, "reject");
    assert_eq!(records[0].result, "rejected_local");
    assert_eq!(records[0].call_id, "run:reject");
    assert_eq!(records[0].tool, "click");
    assert_eq!(records[0].bot, "bot_main");
    assert!(
        records[0].argument_summary.chars().count() <= 200,
        "{}",
        records[0].argument_summary
    );
    assert!(!records[0].argument_summary.contains("汉🙂"));
    assert!(records[0].argument_summary.contains("text"));
    assert!(
        records[0]
            .argument_summary
            .is_char_boundary(records[0].argument_summary.len())
    );
    handle.shutdown().await;
}

#[tokio::test]
async fn policy_change_mid_session_pushes_status_and_new_calls_use_new_policy() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let policy_srv = Arc::clone(&policy);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, status) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        match status {
            Frame::Status { tools, .. } => assert_eq!(tools.len(), 1),
            other => panic!("unexpected status {other:?}"),
        }
        // Local policy changes (e.g. tray toggles settings): node must push a fresh status.
        policy_srv.set_tools(vec![type_tool()]);
        let changed = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("updated status");
        match changed {
            Frame::Status {
                tools, tools_hash, ..
            } => {
                assert_eq!(tools.len(), 1);
                assert_eq!(tools[0].def.name, "type");
                assert_eq!(tools_hash, compute_tools_hash(&tools));
            }
            other => panic!("unexpected frame {other:?}"),
        }
        // Stale call to previously open 'click' is rejected locally + status pushed.
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:old", "click", json!({})),
        )
        .await;
        let mut got_reject = false;
        let mut got_status = false;
        while !(got_reject && got_status) {
            match next_frame(&mut ws, Duration::from_secs(2), true)
                .await
                .expect("frames")
            {
                Frame::Result { id, status, .. } => {
                    assert_eq!(id, "run:old");
                    assert_eq!(status, ResultStatus::RejectedLocal);
                    got_reject = true;
                }
                Frame::Status { .. } => got_status = true,
                _ => {}
            }
        }
        // Newly open tool runs.
        send_frame(&mut ws, &call_frame("m_self", "run:new", "type", json!({}))).await;
        let result = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("result");
        match result {
            Frame::Result { id, status, .. } => {
                assert_eq!(id, "run:new");
                assert_eq!(status, ResultStatus::Ok);
            }
            other => panic!("unexpected frame {other:?}"),
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 1);
    handle.shutdown().await;
}

#[tokio::test]
async fn in_flight_duplicate_executes_once_and_conflicting_content_is_rejected() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool(), type_tool()], 4);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        let first = call_frame("m_self", "run:dup", "click", json!({"sleep_ms": 250}));
        send_frame(&mut ws, &first).await;
        // Same id + same content while first is still running.
        send_frame(&mut ws, &first).await;
        let mut results = Vec::new();
        while results.len() < 2 {
            if let Some(frame) = next_frame(&mut ws, Duration::from_secs(2), true).await
                && matches!(frame, Frame::Result { .. })
            {
                results.push(frame);
            }
        }
        assert_eq!(results[0], results[1]);
        // Same id with different content is rejected and not executed again.
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:dup", "type", json!({"x": 1})),
        )
        .await;
        let conflict = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("conflict result");
        match conflict {
            Frame::Result {
                id, status, error, ..
            } => {
                assert_eq!(id, "run:dup");
                assert_eq!(status, ResultStatus::RejectedLocal);
                assert!(error.unwrap_or_default().contains("different content"));
            }
            other => panic!("unexpected frame {other:?}"),
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 1);
    assert!(handle.metrics.duplicates_replayed.load(Ordering::SeqCst) >= 1);
    handle.shutdown().await;
}

#[tokio::test]
async fn duplicate_after_reconnect_returns_cached_result_without_reexecuting() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        let call = call_frame("m_self", "run:cached", "click", json!({"x": 5}));
        send_frame(&mut ws, &call).await;
        let first_result = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("first result");
        assert!(matches!(first_result, Frame::Result { .. }));
        let _ = ws.close(None).await;

        let (mut ws2, _status2) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n2").await;
        send_frame(&mut ws2, &call).await;
        let second_result = next_frame(&mut ws2, Duration::from_secs(2), true)
            .await
            .expect("cached result");
        assert_eq!(first_result, second_result);
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 1);
    assert!(handle.metrics.connect_count.load(Ordering::SeqCst) >= 2);
    handle.shutdown().await;
}

#[tokio::test]
async fn heartbeat_loss_aborts_in_flight_and_reconnects_with_tombstone() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        let call = call_frame("m_self", "run:hb", "click", json!({"sleep_ms": 5000}));
        send_frame(&mut ws, &call).await;
        let started = Instant::now();
        let mut ping_count = 0usize;
        let mut closed = false;
        loop {
            match tokio::time::timeout(Duration::from_millis(800), ws.next()).await {
                Ok(Some(Ok(Message::Text(text)))) => {
                    if text.as_str() == r#"{"t":"ping"}"# {
                        ping_count += 1;
                    } else if text.contains("\"t\":\"ping\"") {
                        panic!("node ping must be static without ts, got {text}");
                    }
                    // Do not answer the ping: simulate heartbeat loss.
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => {
                    closed = true;
                    break;
                }
                Ok(Some(Ok(_))) => {}
                Err(_) => break,
            }
        }
        assert!(ping_count >= 1, "node must send an active heartbeat ping");
        assert!(closed, "node must close after heartbeat timeout");
        assert!(
            started.elapsed() >= Duration::from_millis(120),
            "node aborted too early"
        );

        let (mut ws2, _status2) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n2").await;
        // Duplicate after the heartbeat abort must not re-execute.
        send_frame(&mut ws2, &call).await;
        let result = next_frame(&mut ws2, Duration::from_secs(2), true)
            .await
            .expect("tombstone result");
        match result {
            Frame::Result { id, status, .. } => {
                assert_eq!(id, "run:hb");
                assert_eq!(status, ResultStatus::RejectedLocal);
            }
            other => panic!("unexpected frame {other:?}"),
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit.clone(),
        |cfg| {
            cfg.idle_heartbeat = Duration::from_millis(40);
            cfg.active_heartbeat = Duration::from_millis(40);
            cfg.heartbeat_abort_timeout = Duration::from_millis(160);
            cfg.reconnect_initial_backoff = Duration::from_millis(20);
            cfg.reconnect_max_backoff = Duration::from_millis(80);
        },
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert!(
        handle
            .metrics
            .calls_aborted_heartbeat
            .load(Ordering::SeqCst)
            >= 1
    );
    assert_eq!(executor.calls(), 1);
    wait_until(|| executor.cancelled() >= 1).await;
    let records = audit.read_all().expect("audit read");
    let aborted = records
        .iter()
        .find(|r| r.call_id == "run:hb")
        .expect("aborted call audit");
    assert_eq!(aborted.result, "cancelled");
    assert!(
        aborted
            .error
            .as_deref()
            .unwrap_or_default()
            .contains("heartbeat")
    );
    handle.shutdown().await;
}

#[tokio::test]
async fn revoke_mid_call_aborts_deletes_key_and_stops_reconnecting() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);
    let key_store = Arc::new(MemoryKeyStore::new());
    key_store
        .store_private_key(&identity.private_bytes())
        .expect("store");

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:revoked", "click", json!({"sleep_ms": 5000})),
        )
        .await;
        tokio::time::sleep(Duration::from_millis(60)).await;
        send_frame(
            &mut ws,
            &Frame::Revoked {
                m: "m_self".to_string(),
            },
        )
        .await;
        while let Some(frame) = next_frame(&mut ws, Duration::from_secs(1), true).await {
            if matches!(frame, Frame::Result { .. }) {
                panic!("revoked session must not send results after revocation");
            }
        }
        // No reconnect should be attempted after revoked.
        let accepted = tokio::time::timeout(Duration::from_millis(250), listener.accept()).await;
        assert!(accepted.is_err(), "node reconnected after revoked");
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        key_store.clone(),
        audit.clone(),
        |_| {},
    );
    wait_connected_metric(&handle).await;
    handle
        .wait_revoked(Duration::from_secs(2))
        .await
        .expect("revoked");
    server.await.expect("server");
    assert!(
        !key_store.contains_key(),
        "private key must be deleted on revoke"
    );
    wait_until(|| executor.cancelled() >= 1).await;
    assert_eq!(handle.metrics.connect_count.load(Ordering::SeqCst), 1);
    let records = audit.read_all().expect("audit read");
    let revoked = records
        .iter()
        .find(|r| r.call_id == "run:revoked")
        .expect("revoked call audit");
    assert_eq!(revoked.result, "cancelled");
    assert!(
        revoked
            .error
            .as_deref()
            .unwrap_or_default()
            .contains("revoked")
    );
    handle.shutdown().await;
}

#[tokio::test]
async fn oversized_result_is_capped_too_large_and_small_result_passes() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        send_frame(
            &mut ws,
            &call_frame(
                "m_self",
                "run:big",
                "click",
                json!({"screenshot_bytes": 2_000_000}),
            ),
        )
        .await;
        let big = next_frame(&mut ws, Duration::from_secs(3), true)
            .await
            .expect("big result");
        match big {
            Frame::Result {
                id,
                status,
                mcp,
                error,
                ..
            } => {
                assert_eq!(id, "run:big");
                assert_eq!(status, ResultStatus::TooLarge);
                assert!(mcp.is_none());
                assert!(error.unwrap_or_default().contains("limit"));
            }
            other => panic!("unexpected frame {other:?}"),
        }
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:small", "click", json!({"x": 1})),
        )
        .await;
        let small = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("small result");
        match small {
            Frame::Result { id, status, .. } => {
                assert_eq!(id, "run:small");
                assert_eq!(status, ResultStatus::Ok);
            }
            other => panic!("unexpected frame {other:?}"),
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit.clone(),
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 2);
    assert!(handle.metrics.calls_too_large.load(Ordering::SeqCst) >= 1);
    let records = audit.read_all().expect("audit read");
    assert!(
        records
            .iter()
            .any(|r| r.call_id == "run:big" && r.result == "too_large")
    );
    handle.shutdown().await;
}

#[tokio::test]
async fn cancel_aborts_running_call_and_returns_cancelled() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:cancel", "click", json!({"sleep_ms": 5000})),
        )
        .await;
        tokio::time::sleep(Duration::from_millis(60)).await;
        send_frame(
            &mut ws,
            &Frame::Cancel {
                m: "m_self".to_string(),
                id: "run:cancel".to_string(),
            },
        )
        .await;
        let result = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("cancel result");
        match result {
            Frame::Result { id, status, .. } => {
                assert_eq!(id, "run:cancel");
                assert_eq!(status, ResultStatus::Cancelled);
            }
            other => panic!("unexpected frame {other:?}"),
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit.clone(),
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 1);
    wait_until(|| executor.cancelled() >= 1).await;
    assert!(handle.metrics.calls_cancelled.load(Ordering::SeqCst) >= 1);
    let records = audit.read_all().expect("audit read");
    assert!(
        records
            .iter()
            .any(|r| r.call_id == "run:cancel" && r.result == "cancelled")
    );
    handle.shutdown().await;
}

#[tokio::test]
async fn stop_distinguishes_running_calls_from_paused_refusals_for_every_tool_kind() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let tools = vec![
        sample_tool("fs_write", "write a file", ToolKind::Fs, false),
        sample_tool("run_exec", "run a command", ToolKind::Run, false),
        sample_tool("click", "click the screen", ToolKind::Screen, false),
        sample_tool("agent_codex", "run the agent", ToolKind::Agent, false),
    ];
    let policy = TestPolicy::new(tools.clone(), 8);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        let running = [
            ("run:fs", "fs_write"),
            ("run:cmd", "run_exec"),
            ("run:screen", "click"),
            ("run:agent", "agent_codex"),
        ];
        for (id, tool) in running {
            send_frame(
                &mut ws,
                &call_frame("m_self", id, tool, json!({"sleep_ms": 5000})),
            )
            .await;
        }
        let mut stopped = Vec::new();
        while stopped.len() < running.len() {
            match next_frame(&mut ws, Duration::from_secs(3), true).await {
                Some(Frame::Result {
                    id, status, error, ..
                }) => stopped.push((id, status, error)),
                Some(_) => {}
                None => break,
            }
        }
        assert_eq!(
            stopped.len(),
            running.len(),
            "missing stopped results: {stopped:?}"
        );
        for (id, status, error) in &stopped {
            assert_eq!(*status, ResultStatus::Cancelled, "call {id} was {status:?}");
            let message = error.as_deref().unwrap_or_default();
            assert!(
                message.contains("Stopped while running") && message.contains("partly finished"),
                "call {id} error was {message:?}"
            );
            assert!(!message.contains("was not run"), "call {id}: {message:?}");
        }

        for (id, tool) in [
            ("run:paused_fs", "fs_write"),
            ("run:paused_cmd", "run_exec"),
            ("run:paused_screen", "click"),
            ("run:paused_agent", "agent_codex"),
        ] {
            send_frame(
                &mut ws,
                &call_frame("m_self", id, tool, json!({"sleep_ms": 5000})),
            )
            .await;
        }
        let mut refused = Vec::new();
        while refused.len() < running.len() {
            match next_frame(&mut ws, Duration::from_secs(3), true).await {
                Some(Frame::Result {
                    id, status, error, ..
                }) => refused.push((id, status, error)),
                Some(_) => {}
                None => break,
            }
        }
        assert_eq!(
            refused.len(),
            running.len(),
            "missing paused results: {refused:?}"
        );
        for (id, status, error) in &refused {
            assert_eq!(*status, ResultStatus::Paused, "call {id} was {status:?}");
            let message = error.as_deref().unwrap_or_default();
            assert!(
                message.contains("refused before it started") && message.contains("was not run"),
                "call {id} error was {message:?}"
            );
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit.clone(),
        |_| {},
    );
    wait_connected_metric(&handle).await;
    wait_until(|| executor.calls() >= 4).await;
    handle.set_paused(true);
    server.await.expect("server");
    assert_eq!(
        executor.calls(),
        4,
        "calls refused while paused must not execute"
    );

    let records = audit.read_all().expect("audit read");
    for id in ["run:fs", "run:cmd", "run:screen", "run:agent"] {
        assert!(
            records
                .iter()
                .any(|record| record.call_id == id && record.result == "stopped"),
            "missing stopped audit for {id}: {records:?}"
        );
    }
    for id in [
        "run:paused_fs",
        "run:paused_cmd",
        "run:paused_screen",
        "run:paused_agent",
    ] {
        assert!(
            records
                .iter()
                .any(|record| record.call_id == id && record.result == "paused"),
            "missing paused audit for {id}: {records:?}"
        );
    }
    handle.shutdown().await;
}

#[tokio::test]
async fn deadline_ms_returns_timeout_and_aborts_execution() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        let started = Instant::now();
        send_frame(
            &mut ws,
            &call_frame_with_deadline(
                "m_self",
                "run:deadline",
                "click",
                json!({"sleep_ms": 5000}),
                100,
            ),
        )
        .await;
        let result = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("timeout result");
        assert!(started.elapsed() < Duration::from_secs(2));
        match result {
            Frame::Result { id, status, .. } => {
                assert_eq!(id, "run:deadline");
                assert_eq!(status, ResultStatus::Timeout);
            }
            other => panic!("unexpected frame {other:?}"),
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit.clone(),
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 1);
    wait_until(|| executor.cancelled() >= 1).await;
    let records = audit.read_all().expect("audit read");
    assert!(
        records
            .iter()
            .any(|r| r.call_id == "run:deadline" && r.result == "timeout")
    );
    handle.shutdown().await;
}

#[tokio::test]
async fn concurrency_limit_returns_busy_without_caching_the_call() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 1);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:slow", "click", json!({"sleep_ms": 250})),
        )
        .await;
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:busy", "click", json!({"x": 1})),
        )
        .await;
        let mut busy_seen = false;
        let mut slow_done = false;
        while !(busy_seen && slow_done) {
            match next_frame(&mut ws, Duration::from_secs(2), true)
                .await
                .expect("frames")
            {
                Frame::Result { id, status, .. } if id == "run:busy" => {
                    assert_eq!(status, ResultStatus::Busy);
                    busy_seen = true;
                }
                Frame::Result { id, status, .. } if id == "run:slow" => {
                    assert_eq!(status, ResultStatus::Ok);
                    slow_done = true;
                }
                _ => {}
            }
        }
        // Busy results are transient and must not be cached: same id can run once now.
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:busy", "click", json!({"x": 1})),
        )
        .await;
        let retry = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("retry result");
        match retry {
            Frame::Result { id, status, .. } => {
                assert_eq!(id, "run:busy");
                assert_eq!(status, ResultStatus::Ok);
            }
            other => panic!("unexpected frame {other:?}"),
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 2);
    assert!(handle.metrics.calls_busy.load(Ordering::SeqCst) >= 1);
    handle.shutdown().await;
}

#[tokio::test]
async fn idle_heartbeat_is_static_ping_without_ts() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        let mut saw_static_ping = false;
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            let remaining = deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(remaining, ws.next()).await {
                Ok(Some(Ok(Message::Text(text)))) => {
                    if text.as_str() == r#"{"t":"ping"}"# {
                        saw_static_ping = true;
                        ws.send(Message::Text(r#"{"t":"pong"}"#.into()))
                            .await
                            .expect("pong");
                        break;
                    }
                    if text.contains("\"t\":\"ping\"") {
                        panic!("idle ping must omit ts, got {text}");
                    }
                }
                Ok(Some(Ok(_))) => {}
                Ok(None) | Ok(Some(Err(_))) => break,
                Err(_) => break,
            }
        }
        assert!(saw_static_ping, "did not receive static idle ping");
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor,
        Arc::new(MemoryKeyStore::new()),
        audit,
        |cfg| {
            cfg.idle_heartbeat = Duration::from_millis(50);
            cfg.active_heartbeat = Duration::from_secs(5);
        },
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    wait_until(|| handle.metrics.pongs_received.load(Ordering::SeqCst) >= 1).await;
    handle.shutdown().await;
}

fn real_engine(dir: &tempfile::TempDir, settings_path: &std::path::Path) -> Arc<PermissionEngine> {
    let home = dir.path().join("home");
    std::fs::create_dir_all(&home).expect("create test home");
    Arc::new(PermissionEngine::with_options(
        EngineOptions::new(settings_path)
            .with_home_dir(Some(home))
            .without_watcher(),
    ))
}

#[tokio::test]
async fn real_engine_closed_tool_rejected_local_fresh_status_and_audit() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let settings_path = dir.path().join("config").join("settings.toml");
    let engine = real_engine(&dir, &settings_path);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, status) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        match status {
            Frame::Status { tools, .. } => {
                assert!(tools.is_empty(), "no settings = everything off")
            }
            other => panic!("unexpected status {other:?}"),
        }
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:closed", "fs_list", json!({})),
        )
        .await;
        let mut rejected = false;
        let mut fresh_status = false;
        while !(rejected && fresh_status) {
            match next_frame(&mut ws, Duration::from_secs(2), true)
                .await
                .expect("frames")
            {
                Frame::Result {
                    id, status, error, ..
                } => {
                    assert_eq!(id, "run:closed");
                    assert_eq!(status, ResultStatus::RejectedLocal);
                    assert!(error.unwrap_or_default().contains("closed"));
                    rejected = true;
                }
                Frame::Status { tools, .. } => {
                    assert!(tools.is_empty());
                    fresh_status = true;
                }
                _ => {}
            }
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        engine,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit.clone(),
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 0);
    let records = audit.read_all().expect("audit read");
    assert!(records.iter().any(|r| {
        r.call_id == "run:closed"
            && r.tool == "fs_list"
            && r.local_decision == "reject"
            && r.result == "rejected_local"
    }));
    handle.shutdown().await;
}

#[tokio::test]
async fn real_engine_settings_change_pushes_status_and_repeated_call_id_runs_once() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let project = dir.path().join("proj");
    std::fs::create_dir_all(&project).expect("project dir");
    let settings_path = dir.path().join("config").join("settings.toml");
    let settings = Settings::default();
    write_settings_atomic(&settings_path, &settings).expect("settings");
    let engine = real_engine(&dir, &settings_path);
    let engine_srv = Arc::clone(&engine);
    let settings_path_srv = settings_path.clone();
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, status) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        match status {
            Frame::Status { tools, .. } => {
                let names: Vec<String> = tools.iter().map(|t| t.def.name.clone()).collect();
                assert!(names.iter().any(|n| n == "fs_list"));
            }
            other => panic!("unexpected status {other:?}"),
        }
        let call = call_frame("m_self", "run:repeat", "fs_list", json!({}));
        send_frame(&mut ws, &call).await;
        send_frame(&mut ws, &call).await;
        let mut results = Vec::new();
        while results.len() < 2 {
            if let Some(frame) = next_frame(&mut ws, Duration::from_secs(2), true).await
                && matches!(frame, Frame::Result { .. })
            {
                results.push(frame);
            }
        }
        assert_eq!(results[0], results[1]);
        match &results[0] {
            Frame::Result { status, .. } => assert_eq!(*status, ResultStatus::Ok),
            other => panic!("unexpected {other:?}"),
        }

        // Changing settings on disk + reload bumps the real engine subscription.
        write_settings_atomic(&settings_path_srv, &Settings::all_off()).expect("settings off");
        engine_srv.reload_settings();
        let updated = next_frame(&mut ws, Duration::from_secs(2), true)
            .await
            .expect("updated status");
        match updated {
            Frame::Status { tools, .. } => assert!(tools.is_empty()),
            other => panic!("unexpected frame {other:?}"),
        }
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        engine,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 1);
    handle.shutdown().await;
}

#[tokio::test]
async fn real_engine_wrong_m_is_refused() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let settings_path = dir.path().join("config").join("settings.toml");
    let engine = real_engine(&dir, &settings_path);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        send_frame(
            &mut ws,
            &call_frame("m_other", "run:wrong", "fs_list", json!({})),
        )
        .await;
        let mut saw_result = false;
        while let Some(frame) = next_frame(&mut ws, Duration::from_millis(250), true).await {
            if matches!(frame, Frame::Result { .. }) {
                saw_result = true;
            }
        }
        assert!(!saw_result);
        let (_ws2, status2) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n2").await;
        assert!(matches!(status2, Frame::Status { .. }));
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        engine,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |_| {},
    );
    wait_connect_count(&handle, 1).await;
    wait_until(|| handle.metrics.security_rejections.load(Ordering::SeqCst) >= 1).await;
    wait_connect_count(&handle, 2).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 0);
    handle.shutdown().await;
}

#[tokio::test]
async fn long_healthy_call_survives_growing_pong_delays_below_timeout() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:long", "click", json!({"sleep_ms": 450})),
        )
        .await;
        let delays = [Duration::from_millis(20), Duration::from_millis(80)];
        let mut ping_index = 0usize;
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(!remaining.is_zero(), "timed out waiting for call result");
            let frame = next_any_frame(&mut ws, remaining)
                .await
                .expect("connection closed before result");
            match frame {
                Frame::Ping { ts } => {
                    let delay = delays[ping_index % delays.len()];
                    ping_index += 1;
                    tokio::time::sleep(delay).await;
                    send_frame(&mut ws, &Frame::Pong { ts }).await;
                }
                Frame::Result { id, status, .. } => {
                    assert_eq!(id, "run:long");
                    assert_eq!(status, ResultStatus::Ok);
                    break;
                }
                _ => {}
            }
        }
        assert!(
            ping_index >= 3,
            "expected several active pings, saw {ping_index}"
        );
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |cfg| {
            // Equal interval and timeout: a growing but sub-timeout pong delay must be healthy.
            cfg.active_heartbeat = Duration::from_millis(100);
            cfg.heartbeat_abort_timeout = Duration::from_millis(100);
            cfg.idle_heartbeat = Duration::from_secs(10);
            cfg.idle_heartbeat_timeout = Duration::from_secs(10);
        },
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 1);
    assert_eq!(
        handle
            .metrics
            .calls_aborted_heartbeat
            .load(Ordering::SeqCst),
        0
    );
    assert_eq!(handle.metrics.calls_executed.load(Ordering::SeqCst), 1);
    handle.shutdown().await;
}

#[tokio::test]
async fn no_pong_with_equal_interval_and_timeout_still_aborts() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        send_frame(
            &mut ws,
            &call_frame("m_self", "run:nopong", "click", json!({"sleep_ms": 5000})),
        )
        .await;
        let started = Instant::now();
        let mut ping_count = 0usize;
        loop {
            match tokio::time::timeout(Duration::from_secs(2), ws.next()).await {
                Ok(Some(Ok(Message::Text(text)))) => {
                    if text.as_str() == r#"{"t":"ping"}"# {
                        ping_count += 1;
                    }
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => break,
                Ok(Some(Ok(_))) => {}
                Err(_) => break,
            }
        }
        assert!(ping_count >= 1, "expected an active ping");
        assert!(
            started.elapsed() >= Duration::from_millis(50),
            "aborted before the no-answer timeout"
        );
        let (mut ws2, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n2").await;
        send_frame(&mut ws2, &Frame::Ping { ts: None }).await;
        let _ = next_frame(&mut ws2, Duration::from_secs(1), false).await;
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |cfg| {
            cfg.active_heartbeat = Duration::from_millis(80);
            cfg.heartbeat_abort_timeout = Duration::from_millis(80);
            cfg.idle_heartbeat = Duration::from_secs(10);
            cfg.idle_heartbeat_timeout = Duration::from_secs(10);
            cfg.reconnect_initial_backoff = Duration::from_millis(20);
            cfg.reconnect_max_backoff = Duration::from_millis(80);
        },
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    wait_until(|| {
        handle
            .metrics
            .calls_aborted_heartbeat
            .load(Ordering::SeqCst)
            >= 1
    })
    .await;
    assert_eq!(executor.calls(), 1);
    wait_until(|| executor.cancelled() >= 1).await;
    assert!(handle.metrics.connect_count.load(Ordering::SeqCst) >= 2);
    handle.shutdown().await;
}

#[tokio::test]
async fn idle_connection_without_pong_reconnects() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        let started = Instant::now();
        let mut ping_count = 0usize;
        loop {
            match tokio::time::timeout(Duration::from_secs(2), ws.next()).await {
                Ok(Some(Ok(Message::Text(text)))) => {
                    if text.as_str() == r#"{"t":"ping"}"# {
                        ping_count += 1;
                    }
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => break,
                Ok(Some(Ok(_))) => {}
                Err(_) => break,
            }
        }
        assert!(ping_count >= 1, "expected an idle ping");
        assert!(
            started.elapsed() >= Duration::from_millis(80),
            "idle connection dropped before the idle timeout"
        );
        let (_ws2, status2) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n2").await;
        assert!(matches!(status2, Frame::Status { .. }));
    });

    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        |cfg| {
            cfg.idle_heartbeat = Duration::from_millis(50);
            cfg.idle_heartbeat_timeout = Duration::from_millis(120);
            cfg.active_heartbeat = Duration::from_secs(5);
            cfg.heartbeat_abort_timeout = Duration::from_secs(5);
            cfg.reconnect_initial_backoff = Duration::from_millis(20);
            cfg.reconnect_max_backoff = Duration::from_millis(80);
        },
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    wait_connect_count(&handle, 2).await;
    assert_eq!(executor.calls(), 0);
    handle.shutdown().await;
}

#[tokio::test]
async fn default_executor_has_no_tools() {
    let executor = NoToolsExecutor;
    let request = ExecutionRequest {
        call_id: "run:1".to_string(),
        bot: "bot".to_string(),
        origin: Origin::Chat,
        tool_name: "click".to_string(),
        arguments: None,
        mcp: dummy_call_request("click", Default::default()),
        cancel: CancelToken::new(),
    };
    let outcome = executor.execute(request).await;
    assert_eq!(outcome.status, ResultStatus::Ok);
    let response = outcome.mcp.expect("mcp response");
    assert!(response.result.is_none());
    let error = response.error.expect("error");
    assert_eq!(error.code, -32601);
    assert!(error.message.contains("not available"));
}

#[tokio::test]
async fn default_config_heartbeats_and_frame_cap_match_design() {
    let config = NodeConfig::new(
        "m_self",
        "hub_main",
        Platform::Macos,
        "wss://hub.example.com/ws/node",
    );
    assert_eq!(config.idle_heartbeat, Duration::from_secs(30));
    assert_eq!(config.active_heartbeat, Duration::from_secs(5));
    assert_eq!(config.heartbeat_abort_timeout, Duration::from_secs(5));
    assert_eq!(config.idle_heartbeat_timeout, Duration::from_secs(10));
    assert_eq!(config.call_id_ttl, Duration::from_secs(45 * 60));
    assert_eq!(config.max_result_frame_bytes, 1_677_721);
}

// ---- bot activity notices (v7 §5.1) ----

#[derive(Default)]
struct RecordingNotifier {
    notices: StdMutex<Vec<ActivityNotice>>,
}

impl RecordingNotifier {
    fn notices(&self) -> Vec<ActivityNotice> {
        self.notices.lock().expect("notices").clone()
    }

    /// Removes and returns the notices raised so far.
    fn take(&self) -> Vec<ActivityNotice> {
        std::mem::take(&mut *self.notices.lock().expect("notices"))
    }
}

impl Notifier for RecordingNotifier {
    fn notify(&self, notice: &ActivityNotice) {
        self.notices.lock().expect("notices").push(notice.clone());
    }
}

struct PanickingNotifier;

impl Notifier for PanickingNotifier {
    fn notify(&self, _notice: &ActivityNotice) {
        panic!("the notification could not be shown");
    }
}

fn bot_call_frame(
    machine_id: &str,
    id: &str,
    bot: &str,
    bot_name: &str,
    tool: &str,
    args: Value,
) -> Frame {
    let map = args.as_object().cloned().unwrap_or_default();
    Frame::Call {
        m: machine_id.to_string(),
        id: id.to_string(),
        bot: bot.to_string(),
        bot_name: Some(bot_name.to_string()),
        bot_avatar: None,
        origin: Origin::Chat,
        deadline_ms: None,
        mcp: dummy_call_request(tool, map),
    }
}

async fn next_result(
    ws: &mut WebSocketStream<TcpStream>,
    id: &str,
) -> (ResultStatus, Option<String>) {
    let deadline = Instant::now() + Duration::from_secs(4);
    while Instant::now() < deadline {
        match next_frame(ws, Duration::from_millis(500), true).await {
            Some(Frame::Result {
                id: got,
                status,
                error,
                ..
            }) if got == id => return (status, error),
            Some(_) => {}
            None => {}
        }
    }
    panic!("no result for {id}");
}

#[tokio::test]
async fn bot_activity_notice_is_one_per_idle_period_and_skips_refused_calls() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let tools = vec![
        sample_tool("click", "click the screen", ToolKind::Screen, false),
        sample_tool("fs_write", "write a file", ToolKind::Fs, false),
    ];
    let policy = TestPolicy::new(tools, 4);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);
    let notifier = Arc::new(RecordingNotifier::default());
    let clock = Arc::new(tinybots_node::clock::ManualClock::new(1_800_000_000_000));
    let notices = Arc::new(ActivityNotifier::new(
        Arc::clone(&clock) as Arc<dyn tinybots_node::clock::Clock>,
        Arc::clone(&notifier) as Arc<dyn Notifier>,
    ));
    let (advance_tx, advance_rx) = tokio::sync::oneshot::channel::<()>();

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;

        // Refused locally: no notice, and the arguments never reach a notice.
        send_frame(
            &mut ws,
            &bot_call_frame(
                "m_self",
                "run:refused",
                "bot_pip",
                "Pip",
                "run_exec",
                json!({"cmd": "rm", "args": ["-rf", "/tmp/notes.txt"]}),
            ),
        )
        .await;
        let (status, _) = next_result(&mut ws, "run:refused").await;
        assert_eq!(status, ResultStatus::RejectedLocal);

        // Two accepted calls at the same instant from two bots.
        send_frame(
            &mut ws,
            &bot_call_frame(
                "m_self",
                "run:pip",
                "bot_pip",
                "Pip",
                "click",
                json!({"x": 1}),
            ),
        )
        .await;
        send_frame(
            &mut ws,
            &bot_call_frame(
                "m_self",
                "run:sunny",
                "bot_sunny",
                "Sunny",
                "fs_write",
                json!({"path": "/tmp/notes.txt"}),
            ),
        )
        .await;
        assert_eq!(next_result(&mut ws, "run:pip").await.0, ResultStatus::Ok);
        assert_eq!(next_result(&mut ws, "run:sunny").await.0, ResultStatus::Ok);

        // The test advances the injected clock past the idle window.
        let _ = advance_rx.await;
        send_frame(
            &mut ws,
            &bot_call_frame(
                "m_self",
                "run:again",
                "bot_sunny",
                "Sunny",
                "click",
                json!({"x": 2}),
            ),
        )
        .await;
        assert_eq!(next_result(&mut ws, "run:again").await.0, ResultStatus::Ok);
    });

    let handle = spawn_test_node_with_notices(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        Arc::clone(&notices),
        |_| {},
    );
    wait_connected_metric(&handle).await;

    wait_until(|| notifier.notices().len() == 1).await;
    let first = notifier.take().remove(0);
    assert_eq!(first.title, "tinybots");
    assert_eq!(first.body, "Pip is using this computer");
    assert!(!first.body.contains("click"));
    assert!(!first.body.contains("/tmp/notes.txt"));

    clock.advance_ms(tinybots_node::notify::IDLE_NOTICE_WINDOW_MS);
    let _ = advance_tx.send(());

    wait_until(|| !notifier.notices().is_empty()).await;
    let second = notifier.take().remove(0);
    assert_eq!(second.body, "Sunny is using this computer");
    assert_eq!(executor.calls(), 3);
    server.await.expect("server");
    assert_eq!(notifier.notices().len(), 0);
    handle.shutdown().await;
}

#[tokio::test]
async fn a_paused_computer_never_raises_a_bot_activity_notice() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);
    let notifier = Arc::new(RecordingNotifier::default());
    let notices = Arc::new(ActivityNotifier::new(
        Arc::new(SystemClock),
        Arc::clone(&notifier) as Arc<dyn Notifier>,
    ));

    let server = tokio::spawn(async move {
        let (mut ws, status) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        assert!(matches!(status, Frame::Status { paused: true, .. }));
        send_frame(
            &mut ws,
            &bot_call_frame("m_self", "run:paused", "bot_pip", "Pip", "click", json!({})),
        )
        .await;
        let (result, error) = next_result(&mut ws, "run:paused").await;
        assert_eq!(result, ResultStatus::Paused);
        assert!(
            error.unwrap_or_default().contains("was not run"),
            "paused refusal must say the call was not run"
        );
    });

    let handle = spawn_test_node_with_notices(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        Arc::clone(&notices),
        |cfg| cfg.paused = true,
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 0);
    assert!(notifier.notices().is_empty());
    handle.shutdown().await;
}

#[tokio::test]
async fn a_failing_notifier_never_stops_or_delays_the_call() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let identity_srv = identity.clone();
    let dir = tempfile::tempdir().expect("tempdir");
    let policy = TestPolicy::new(vec![click_tool()], 2);
    let executor = Arc::new(TestExecutor::default());
    let audit = thread_audit(&dir);
    let notices = Arc::new(ActivityNotifier::new(
        Arc::new(SystemClock),
        Arc::new(PanickingNotifier),
    ));

    let server = tokio::spawn(async move {
        let (mut ws, _) =
            accept_and_handshake(&listener, "m_self", "hub_main", &identity_srv, "n1").await;
        send_frame(
            &mut ws,
            &bot_call_frame("m_self", "run:ok", "bot_pip", "Pip", "click", json!({})),
        )
        .await;
        assert_eq!(next_result(&mut ws, "run:ok").await.0, ResultStatus::Ok);
    });

    let handle = spawn_test_node_with_notices(
        "m_self",
        format!("ws://127.0.0.1:{port}/ws/node"),
        identity,
        policy,
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        audit,
        notices,
        |_| {},
    );
    wait_connected_metric(&handle).await;
    server.await.expect("server");
    assert_eq!(executor.calls(), 1);
    handle.shutdown().await;
}

// ---- web-started updates ----

fn update_link() -> Arc<UpdateLink> {
    let link = Arc::new(UpdateLink::default());
    link.set_capability(Capability::for_platform("macos", "aarch64", true));
    link
}

struct UpdateNode {
    handle: NodeHandle,
    ws: WebSocketStream<TcpStream>,
    executor: Arc<TestExecutor>,
    _dir: tempfile::TempDir,
}

async fn connect_update_node(link: &Arc<UpdateLink>) -> UpdateNode {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let identity = NodeIdentity::generate();
    let dir = tempfile::tempdir().expect("tempdir");
    let executor = Arc::new(TestExecutor::default());
    let link = Arc::clone(link);
    let handle = spawn_test_node(
        "m_self",
        format!("ws://127.0.0.1:{port}"),
        identity.clone(),
        TestPolicy::new(vec![click_tool()], 2),
        executor.clone(),
        Arc::new(MemoryKeyStore::new()),
        thread_audit(&dir),
        |config| config.update = Some(link),
    );
    let (ws, _) = accept_and_handshake(&listener, "m_self", "hub_main", &identity, "n1").await;
    UpdateNode {
        handle,
        ws,
        executor,
        _dir: dir,
    }
}

async fn expect_frame(node: &mut UpdateNode) -> Frame {
    next_frame(&mut node.ws, Duration::from_secs(2), true)
        .await
        .expect("a frame")
}

#[tokio::test]
async fn an_older_hub_never_receives_update_frames() {
    let link = update_link();
    let mut requests = link.take_requests().expect("requests");
    let mut node = connect_update_node(&link).await;

    // No `hub_features`: nothing about updates is sent, and an `update` that
    // arrives anyway is ignored.
    send_frame(
        &mut node.ws,
        &Frame::Update {
            m: "m_self".into(),
            id: "upd_1".into(),
            version: None,
        },
    )
    .await;
    link.set_capability(Capability::for_platform("macos", "aarch64", true));
    assert_eq!(
        next_frame(&mut node.ws, Duration::from_millis(200), true).await,
        None
    );
    assert!(requests.try_recv().is_err());
    node.handle.shutdown().await;
}

#[tokio::test]
async fn a_newer_hub_gets_the_capability_request_progress_and_refused_work() {
    let link = update_link();
    let mut requests = link.take_requests().expect("requests");
    let mut node = connect_update_node(&link).await;

    send_frame(
        &mut node.ws,
        &Frame::HubFeatures {
            remote_update: true,
        },
    )
    .await;
    assert!(matches!(
        expect_frame(&mut node).await,
        Frame::UpdateInfo { remote: true, job: None, ref target, .. }
            if target.as_deref() == Some("darwin-aarch64")
    ));

    send_frame(
        &mut node.ws,
        &Frame::Update {
            m: "m_self".into(),
            id: "upd_1".into(),
            version: Some("9.0.0".into()),
        },
    )
    .await;
    let request = tokio::time::timeout(Duration::from_secs(2), requests.recv())
        .await
        .expect("request in time")
        .expect("request");
    assert_eq!(request.version.as_deref(), Some("9.0.0"));
    assert!(matches!(
        expect_frame(&mut node).await,
        Frame::UpdateStatus { job, .. } if job.id == "upd_1" && job.phase == UpdatePhase::Downloading
    ));

    let closed = link
        .gate
        .close_if_idle(Duration::ZERO)
        .expect("nothing is running");
    send_frame(
        &mut node.ws,
        &call_frame("m_self", "run:late", "click", json!({})),
    )
    .await;
    assert!(matches!(
        expect_frame(&mut node).await,
        Frame::Result { status: ResultStatus::Busy, error: Some(ref error), .. }
            if error.contains("installing an update")
    ));
    assert_eq!(node.executor.calls.load(Ordering::SeqCst), 0);

    // A failed install reopens the door.
    drop(closed);
    send_frame(
        &mut node.ws,
        &call_frame("m_self", "run:after", "click", json!({})),
    )
    .await;
    assert!(matches!(
        expect_frame(&mut node).await,
        Frame::Result {
            status: ResultStatus::Ok,
            ..
        }
    ));
    node.handle.shutdown().await;
}
