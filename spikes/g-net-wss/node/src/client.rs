//! Outbound WSS desktop node client implementing v7 §6.1–§6.7:
//! - Ed25519 challenge-response (`hello` -> `challenge` -> `auth` -> `status`)
//! - Strict downstream identity binding (`m == self.machine_id`)
//! - Local permission check (`rejected_local` + immediate `status` resend on stale cache)
//! - 10-minute `call_id` idempotency cache
//! - Idle 30s (static `{"t":"ping"}` for DO Hibernation auto-response) / active 5s heartbeats
//! - In-flight abort after 5s without heartbeat response (v7 §6.7)
//! - Exponential reconnect backoff (stopping permanently on `revoked`)

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Map, Value};
use tinybots_protocol::{
    Frame, JsonRpcId, McpJsonRpcResponse, McpToolsCallRequest, Platform, ResultStatus,
    ToolDescriptor,
};
use tokio::sync::{mpsc, Mutex, RwLock};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;

use crate::crypto::{compute_tools_hash, NodeIdentity};
use crate::proxy::{connect_outbound_ws, ProxyMode};

#[derive(Debug, Clone)]
pub struct NodeConfig {
    pub machine_id: String,
    pub hub_id: String,
    pub platform: Platform,
    pub node_version: String,
    pub ws_url: String,
    pub proxy_mode: ProxyMode,
    pub idle_heartbeat: Duration,
    pub active_heartbeat: Duration,
    pub heartbeat_abort_timeout: Duration,
    pub reconnect_initial_backoff: Duration,
    pub reconnect_max_backoff: Duration,
    /// When true, idle pings omit `ts` (`{"t":"ping"}`) so Hub DO `setWebSocketAutoResponse`
    /// answers them without waking the Durable Object from Hibernation (v7 §11).
    pub use_static_idle_ping: bool,
    pub custom_tls: Option<Arc<rustls::ClientConfig>>,
}

impl NodeConfig {
    pub fn new(machine_id: impl Into<String>, platform: Platform, ws_url: impl Into<String>) -> Self {
        Self {
            machine_id: machine_id.into(),
            hub_id: "hub_main".to_string(),
            platform,
            node_version: "0.1.0-spike".to_string(),
            ws_url: ws_url.into(),
            proxy_mode: ProxyMode::Auto,
            idle_heartbeat: Duration::from_secs(30),
            active_heartbeat: Duration::from_secs(5),
            heartbeat_abort_timeout: Duration::from_secs(5),
            reconnect_initial_backoff: Duration::from_millis(150),
            reconnect_max_backoff: Duration::from_secs(10),
            use_static_idle_ping: true,
            custom_tls: None,
        }
    }
}

pub type ExecFuture =
    Pin<Box<dyn Future<Output = (ResultStatus, Option<McpJsonRpcResponse>, Option<String>)> + Send>>;

pub trait ToolExecutor: Send + Sync + 'static {
    fn execute(&self, call_id: String, mcp: McpToolsCallRequest) -> ExecFuture;
}

/// Deterministic mock executor for G-net testing:
/// - `sleep_ms` arg sleeps for N ms (used to test cancellation & 5s heartbeat abort)
/// - `screenshot_bytes` arg generates an MCP image block with N raw bytes encoded as base64
/// - otherwise echoes tool name + args + machine tag
pub struct MockToolExecutor {
    pub tag: String,
}

impl MockToolExecutor {
    pub fn new(tag: impl Into<String>) -> Self {
        Self { tag: tag.into() }
    }
}

impl ToolExecutor for MockToolExecutor {
    fn execute(&self, _call_id: String, mcp: McpToolsCallRequest) -> ExecFuture {
        let tag = self.tag.clone();
        Box::pin(async move {
            let args = mcp.params.arguments.unwrap_or_default();
            if let Some(ms) = args.get("sleep_ms").and_then(Value::as_u64) {
                tokio::time::sleep(Duration::from_millis(ms)).await;
            }
            if let Some(raw_bytes) = args.get("screenshot_bytes").and_then(Value::as_u64) {
                let b64_len = (raw_bytes as usize).div_ceil(3) * 4;
                let data = "A".repeat(b64_len);
                let resp = McpJsonRpcResponse {
                    jsonrpc: "2.0".to_string(),
                    id: Some(mcp.id),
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
                return (ResultStatus::Ok, Some(resp), None);
            }
            let resp = McpJsonRpcResponse {
                jsonrpc: "2.0".to_string(),
                id: Some(mcp.id),
                result: Some(json!({
                    "content": [{
                        "type": "text",
                        "text": format!("ok:{}:{}:{}", tag, mcp.params.name, Value::Object(args))
                    }],
                    "isError": false
                })),
                error: None,
                extra: Default::default(),
            };
            (ResultStatus::Ok, Some(resp), None)
        })
    }
}

#[derive(Debug, Default)]
pub struct NodeMetrics {
    pub connected: AtomicBool,
    pub revoked: AtomicBool,
    pub connect_count: AtomicU64,
    pub pongs_received: AtomicU64,
    pub calls_executed: AtomicU64,
    pub calls_cancelled: AtomicU64,
    pub calls_aborted_heartbeat: AtomicU64,
    pub security_rejections: AtomicU64,
}

enum ControlCmd {
    UpdateStatus {
        tools: Vec<ToolDescriptor>,
        paused: bool,
    },
    SendRawFrame(Frame),
    ForceDisconnect,
    Shutdown,
}

struct CachedResult {
    recorded_at: Instant,
    frame: Frame,
}

pub struct NodeHandle {
    cmd_tx: mpsc::UnboundedSender<ControlCmd>,
    pub metrics: Arc<NodeMetrics>,
    join: Mutex<Option<JoinHandle<()>>>,
}

impl NodeHandle {
    pub async fn wait_connected(&self, timeout: Duration) -> Result<()> {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if self.metrics.connected.load(Ordering::SeqCst) {
                return Ok(());
            }
            if self.metrics.revoked.load(Ordering::SeqCst) {
                bail!("node was revoked while waiting to connect");
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        bail!("timed out waiting for node to connect")
    }

    pub async fn wait_revoked(&self, timeout: Duration) -> Result<()> {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if self.metrics.revoked.load(Ordering::SeqCst) {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        bail!("timed out waiting for node to be revoked")
    }

    pub fn update_tools(&self, tools: Vec<ToolDescriptor>, paused: bool) -> Result<()> {
        self.cmd_tx
            .send(ControlCmd::UpdateStatus { tools, paused })
            .map_err(|_| anyhow!("node loop exited"))
    }

    pub fn send_raw_frame(&self, frame: Frame) -> Result<()> {
        self.cmd_tx
            .send(ControlCmd::SendRawFrame(frame))
            .map_err(|_| anyhow!("node loop exited"))
    }

    pub fn force_disconnect(&self) -> Result<()> {
        self.cmd_tx
            .send(ControlCmd::ForceDisconnect)
            .map_err(|_| anyhow!("node loop exited"))
    }

    pub async fn shutdown(&self) {
        let _ = self.cmd_tx.send(ControlCmd::Shutdown);
        if let Some(handle) = self.join.lock().await.take() {
            let _ = handle.await;
        }
    }
}

pub fn spawn_node(
    config: NodeConfig,
    identity: NodeIdentity,
    initial_tools: Vec<ToolDescriptor>,
    executor: Arc<dyn ToolExecutor>,
) -> NodeHandle {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let metrics = Arc::new(NodeMetrics::default());
    let metrics_clone = Arc::clone(&metrics);
    let join = tokio::spawn(async move {
        run_node_loop(config, identity, initial_tools, executor, cmd_rx, metrics_clone).await;
    });
    NodeHandle {
        cmd_tx,
        metrics,
        join: Mutex::new(Some(join)),
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

async fn run_node_loop(
    config: NodeConfig,
    identity: NodeIdentity,
    initial_tools: Vec<ToolDescriptor>,
    executor: Arc<dyn ToolExecutor>,
    mut cmd_rx: mpsc::UnboundedReceiver<ControlCmd>,
    metrics: Arc<NodeMetrics>,
) {
    let current_tools = Arc::new(RwLock::new(initial_tools));
    let paused = Arc::new(AtomicBool::new(false));
    let result_cache: Arc<Mutex<HashMap<String, CachedResult>>> =
        Arc::new(Mutex::new(HashMap::new()));

    let mut backoff = config.reconnect_initial_backoff;

    loop {
        if metrics.revoked.load(Ordering::SeqCst) {
            break;
        }

        let session_outcome = run_single_session(
            &config,
            &identity,
            &current_tools,
            &paused,
            &executor,
            &result_cache,
            &mut cmd_rx,
            &metrics,
        )
        .await;

        metrics.connected.store(false, Ordering::SeqCst);

        match session_outcome {
            SessionExit::Shutdown | SessionExit::Revoked => break,
            SessionExit::Disconnected { was_authenticated } => {
                if was_authenticated {
                    backoff = config.reconnect_initial_backoff;
                }
                // Wait backoff while still responsive to Shutdown commands.
                let sleep = tokio::time::sleep(backoff);
                tokio::pin!(sleep);
                let mut should_shutdown = false;
                loop {
                    tokio::select! {
                        _ = &mut sleep => break,
                        cmd = cmd_rx.recv() => {
                            match cmd {
                                Some(ControlCmd::Shutdown) | None => {
                                    should_shutdown = true;
                                    break;
                                }
                                Some(ControlCmd::UpdateStatus { tools, paused: p }) => {
                                    *current_tools.write().await = tools;
                                    paused.store(p, Ordering::SeqCst);
                                }
                                Some(_) => {}
                            }
                        }
                    }
                }
                if should_shutdown {
                    break;
                }
                backoff = (backoff * 2).min(config.reconnect_max_backoff);
            }
        }
    }
}

enum SessionExit {
    Shutdown,
    Revoked,
    Disconnected { was_authenticated: bool },
}

#[allow(clippy::too_many_arguments)]
async fn run_single_session(
    config: &NodeConfig,
    identity: &NodeIdentity,
    current_tools: &Arc<RwLock<Vec<ToolDescriptor>>>,
    paused: &Arc<AtomicBool>,
    executor: &Arc<dyn ToolExecutor>,
    result_cache: &Arc<Mutex<HashMap<String, CachedResult>>>,
    cmd_rx: &mut mpsc::UnboundedReceiver<ControlCmd>,
    metrics: &Arc<NodeMetrics>,
) -> SessionExit {
    let Ok((mut ws, _resolved_proxy)) =
        connect_outbound_ws(&config.ws_url, &config.proxy_mode, config.custom_tls.clone()).await
    else {
        return SessionExit::Disconnected {
            was_authenticated: false,
        };
    };

    // 1. Send hello
    let hello = Frame::Hello {
        m: config.machine_id.clone(),
        hub_id: config.hub_id.clone(),
        platform: config.platform,
        node_version: config.node_version.clone(),
    };
    let Ok(hello_json) = hello.to_json_string() else {
        return SessionExit::Disconnected {
            was_authenticated: false,
        };
    };
    if ws.send(Message::Text(hello_json.into())).await.is_err() {
        return SessionExit::Disconnected {
            was_authenticated: false,
        };
    }

    // 2. Receive challenge
    let nonce = loop {
        match tokio::time::timeout(Duration::from_secs(10), ws.next()).await {
            Ok(Some(Ok(Message::Text(text)))) => match Frame::from_json_str(&text) {
                Ok(Frame::Challenge { nonce }) => break nonce,
                _ => {
                    return SessionExit::Disconnected {
                        was_authenticated: false,
                    };
                }
            },
            _ => {
                return SessionExit::Disconnected {
                    was_authenticated: false,
                };
            }
        }
    };

    // 3. Send Ed25519 signed auth
    let sig = identity.sign_challenge(&nonce, &config.machine_id, &config.hub_id);
    let auth = Frame::Auth { sig };
    if ws
        .send(Message::Text(auth.to_json_string().unwrap().into()))
        .await
        .is_err()
    {
        return SessionExit::Disconnected {
            was_authenticated: false,
        };
    }

    // 4. Send initial status
    let tools_snapshot = current_tools.read().await.clone();
    let status = Frame::Status {
        m: config.machine_id.clone(),
        paused: paused.load(Ordering::SeqCst),
        tools_hash: compute_tools_hash(&tools_snapshot),
        tools: tools_snapshot,
    };
    if ws
        .send(Message::Text(status.to_json_string().unwrap().into()))
        .await
        .is_err()
    {
        return SessionExit::Disconnected {
            was_authenticated: false,
        };
    }

    metrics.connected.store(true, Ordering::SeqCst);
    metrics.connect_count.fetch_add(1, Ordering::SeqCst);

    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Frame>();
    let mut in_flight: HashMap<String, JoinHandle<()>> = HashMap::new();
    let mut last_pong_at = Instant::now();
    let mut last_ping_sent_at = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_millis(50));

    let exit_reason = loop {
        // Reap finished task handles from in_flight map.
        in_flight.retain(|_, handle| !handle.is_finished());
        let has_in_flight = !in_flight.is_empty();

        tokio::select! {
            _ = tick.tick() => {
                let now = Instant::now();
                let hb_interval = if has_in_flight {
                    config.active_heartbeat
                } else {
                    config.idle_heartbeat
                };
                if now.duration_since(last_ping_sent_at) >= hb_interval {
                    let ping = if has_in_flight || !config.use_static_idle_ping {
                        Frame::Ping { ts: Some(now_epoch_ms()) }
                    } else {
                        Frame::Ping { ts: None }
                    };
                    if ws.send(Message::Text(ping.to_json_string().unwrap().into())).await.is_err() {
                        break SessionExit::Disconnected { was_authenticated: true };
                    }
                    last_ping_sent_at = now;
                }
                // v7 §6.7: Abort in-flight calls after 5s without heartbeat response.
                if has_in_flight && now.duration_since(last_pong_at) >= config.heartbeat_abort_timeout {
                    let aborted = in_flight.len() as u64;
                    for (_, handle) in in_flight.drain() {
                        handle.abort();
                    }
                    metrics.calls_aborted_heartbeat.fetch_add(aborted, Ordering::SeqCst);
                    let _ = ws.close(None).await;
                    break SessionExit::Disconnected { was_authenticated: true };
                }
            }

            Some(out_frame) = out_rx.recv() => {
                let json = match out_frame.to_json_string() {
                    Ok(s) => s,
                    Err(_) => continue,
                };
                if ws.send(Message::Text(json.into())).await.is_err() {
                    break SessionExit::Disconnected { was_authenticated: true };
                }
            }

            cmd = cmd_rx.recv() => {
                match cmd {
                    Some(ControlCmd::Shutdown) | None => {
                        let _ = ws.close(None).await;
                        break SessionExit::Shutdown;
                    }
                    Some(ControlCmd::ForceDisconnect) => {
                        let _ = ws.close(None).await;
                        break SessionExit::Disconnected { was_authenticated: true };
                    }
                    Some(ControlCmd::UpdateStatus { tools, paused: p }) => {
                        *current_tools.write().await = tools.clone();
                        paused.store(p, Ordering::SeqCst);
                        let status = Frame::Status {
                            m: config.machine_id.clone(),
                            paused: p,
                            tools_hash: compute_tools_hash(&tools),
                            tools,
                        };
                        let _ = out_tx.send(status);
                    }
                    Some(ControlCmd::SendRawFrame(frame)) => {
                        let _ = out_tx.send(frame);
                    }
                }
            }

            incoming = ws.next() => {
                let msg = match incoming {
                    Some(Ok(m)) => m,
                    _ => break SessionExit::Disconnected { was_authenticated: true },
                };
                match msg {
                    Message::Text(text) => {
                        let Ok(frame) = Frame::from_json_str(&text) else {
                            metrics.security_rejections.fetch_add(1, Ordering::SeqCst);
                            continue;
                        };
                        // Enforce downstream identity binding (v7 §9.2).
                        if let Some(m) = frame.machine_id() {
                            if m != config.machine_id {
                                metrics.security_rejections.fetch_add(1, Ordering::SeqCst);
                                continue;
                            }
                        }
                        match frame {
                            Frame::Pong { .. } => {
                                last_pong_at = Instant::now();
                                metrics.pongs_received.fetch_add(1, Ordering::SeqCst);
                            }
                            Frame::Ping { ts } => {
                                last_pong_at = Instant::now();
                                let _ = out_tx.send(Frame::Pong { ts });
                            }
                            Frame::Revoked { .. } => {
                                for (_, handle) in in_flight.drain() {
                                    handle.abort();
                                }
                                metrics.revoked.store(true, Ordering::SeqCst);
                                let _ = ws.close(None).await;
                                break SessionExit::Revoked;
                            }
                            Frame::Cancel { id, .. } => {
                                if let Some(handle) = in_flight.remove(&id) {
                                    handle.abort();
                                    metrics.calls_cancelled.fetch_add(1, Ordering::SeqCst);
                                    let _ = out_tx.send(Frame::Result {
                                        m: config.machine_id.clone(),
                                        id,
                                        status: ResultStatus::Cancelled,
                                        ms: 0,
                                        mcp: None,
                                        error: Some("Cancelled by Hub".to_string()),
                                    });
                                }
                            }
                            Frame::Call { id, mcp, .. } => {
                                // Check 10-minute idempotency cache (v7 §6.5).
                                {
                                    let mut cache = result_cache.lock().await;
                                    cache.retain(|_, v| v.recorded_at.elapsed() < Duration::from_secs(600));
                                    if let Some(cached) = cache.get(&id) {
                                        let _ = out_tx.send(cached.frame.clone());
                                        continue;
                                    }
                                }
                                if paused.load(Ordering::SeqCst) {
                                    let _ = out_tx.send(Frame::Result {
                                        m: config.machine_id.clone(),
                                        id,
                                        status: ResultStatus::Paused,
                                        ms: 0,
                                        mcp: None,
                                        error: Some("Node is paused locally".to_string()),
                                    });
                                    continue;
                                }
                                // Check local tool allowlist (settings.toml truth); reject stale cache & push status!
                                let tools_now = current_tools.read().await.clone();
                                let open_names: HashSet<&str> =
                                    tools_now.iter().map(|t| t.def.name.as_str()).collect();
                                if !open_names.contains(mcp.params.name.as_str()) {
                                    let _ = out_tx.send(Frame::Result {
                                        m: config.machine_id.clone(),
                                        id,
                                        status: ResultStatus::RejectedLocal,
                                        ms: 0,
                                        mcp: None,
                                        error: Some(format!(
                                            "Tool '{}' is not open in local settings",
                                            mcp.params.name
                                        )),
                                    });
                                    let _ = out_tx.send(Frame::Status {
                                        m: config.machine_id.clone(),
                                        paused: paused.load(Ordering::SeqCst),
                                        tools_hash: compute_tools_hash(&tools_now),
                                        tools: tools_now,
                                    });
                                    continue;
                                }

                                // Reset heartbeat grace clock on fresh call dispatch so 5s abort
                                // measures 5s without heartbeat *during* this active call.
                                if in_flight.is_empty() {
                                    last_pong_at = Instant::now();
                                }

                                let exec = Arc::clone(executor);
                                let tx = out_tx.clone();
                                let cache_ref = Arc::clone(result_cache);
                                let metrics_ref = Arc::clone(metrics);
                                let machine_id = config.machine_id.clone();
                                let call_id = id.clone();

                                let handle = tokio::spawn(async move {
                                    let started = Instant::now();
                                    let (status, mcp_resp, error) = exec.execute(call_id.clone(), mcp).await;
                                    let ms = started.elapsed().as_millis() as u64;
                                    let res_frame = Frame::Result {
                                        m: machine_id,
                                        id: call_id.clone(),
                                        status,
                                        ms,
                                        mcp: mcp_resp,
                                        error,
                                    };
                                    cache_ref.lock().await.insert(
                                        call_id,
                                        CachedResult {
                                            recorded_at: Instant::now(),
                                            frame: res_frame.clone(),
                                        },
                                    );
                                    metrics_ref.calls_executed.fetch_add(1, Ordering::SeqCst);
                                    let _ = tx.send(res_frame);
                                });
                                in_flight.insert(id, handle);
                            }
                            _ => {}
                        }
                    }
                    Message::Close(_) => break SessionExit::Disconnected { was_authenticated: true },
                    Message::Ping(payload) => {
                        let _ = ws.send(Message::Pong(payload)).await;
                    }
                    Message::Pong(_) => {
                        last_pong_at = Instant::now();
                    }
                    _ => {}
                }
            }
        }
    };

    // Abort any remaining in-flight tasks on session exit.
    for (_, handle) in in_flight.drain() {
        handle.abort();
    }
    exit_reason
}

/// Helper to construct sample ToolDescriptor definitions in Rust tests.
pub fn sample_tool(
    name: &str,
    description: &str,
    kind: tinybots_protocol::ToolKind,
    readonly: bool,
) -> ToolDescriptor {
    let mut props = Map::new();
    props.insert("x".to_string(), json!({ "type": "number" }));
    props.insert("sleep_ms".to_string(), json!({ "type": "integer" }));
    props.insert("screenshot_bytes".to_string(), json!({ "type": "integer" }));
    let mut schema = Map::new();
    schema.insert("type".to_string(), json!("object"));
    schema.insert("properties".to_string(), Value::Object(props));
    ToolDescriptor {
        def: tinybots_protocol::McpToolDefinition {
            name: name.to_string(),
            description: Some(description.to_string()),
            input_schema: schema,
            extra: Default::default(),
        },
        kind,
        readonly,
    }
}

pub fn dummy_call_request(tool_name: &str, args: Map<String, Value>) -> McpToolsCallRequest {
    McpToolsCallRequest {
        jsonrpc: "2.0".to_string(),
        id: JsonRpcId::Number(1),
        method: "tools/call".to_string(),
        params: tinybots_protocol::McpToolsCallParams {
            name: tool_name.to_string(),
            arguments: Some(args),
            extra: Default::default(),
        },
        extra: Default::default(),
    }
}
