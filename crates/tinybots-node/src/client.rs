//! Outbound WSS desktop node client implementing design v7 §6.1–§6.7:
//! Ed25519 challenge-response, strict protocol gate, policy gate at execution
//! time, 45-minute `call_id` dedup (outliving long jobs), static idle/active
//! heartbeats, exponential
//! reconnect backoff with jitter, revocation handling and local JSONL auditing.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use futures_util::{SinkExt, StreamExt};
use tinybots_protocol::{
    Frame, JsonRpcId, McpToolsCallRequest, Origin, Platform, ResultStatus, ToolDescriptor,
};
use tokio::sync::{Mutex, mpsc, watch};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;

use crate::audit::{AuditLog, AuditRecord, argument_summary, status_label};
use crate::dedup::{
    CacheLookup, DEFAULT_CALL_ID_TTL, DEFAULT_DEDUP_MAX_BYTES, DEFAULT_DEDUP_MAX_ENTRIES,
    ResultCache, call_fingerprint,
};
use crate::executor::{CancelToken, ExecutionOutcome, ExecutionRequest, ToolExecutor};
use crate::gate::{MAX_RESULT_FRAME_BYTES, encode_result_with_cap, validate_authenticated_inbound};
use crate::identity::{KeyStore, NodeIdentity};
use crate::notify::ActivityNotifier;
use crate::policy::{Decision, LocalPolicy, ToolSnapshot};
use crate::proxy::{NodeWsStream, ProxyMode, connect_outbound_ws};
use crate::remote_update::{INSTALLING_REFUSAL, Report, UpdateLink, WorkGuard};

/// Bot names come from the Hub and are shown in tray labels and recent
/// activity. Keep them short and plain; fall back to the id when absent.
pub const MAX_BOT_NAME_CHARS: usize = 80;

pub fn display_bot_name(bot_id: &str, bot_name: Option<&str>) -> String {
    let cleaned = bot_name
        .unwrap_or("")
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>();
    let trimmed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.is_empty() {
        return bot_id.to_string();
    }
    trimmed.chars().take(MAX_BOT_NAME_CHARS).collect()
}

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
    pub idle_heartbeat_timeout: Duration,
    pub reconnect_initial_backoff: Duration,
    pub reconnect_max_backoff: Duration,
    pub connect_timeout: Duration,
    pub handshake_timeout: Duration,
    pub call_id_ttl: Duration,
    pub dedup_max_entries: usize,
    pub dedup_max_bytes: usize,
    pub max_result_frame_bytes: usize,
    pub credentials_path: Option<PathBuf>,
    /// Initial pause state, persisted by the desktop app across restarts.
    pub paused: bool,
    /// Web-started updates. Absent in headless runs, which cannot update.
    pub update: Option<Arc<UpdateLink>>,
}

impl NodeConfig {
    pub fn new(
        machine_id: impl Into<String>,
        hub_id: impl Into<String>,
        platform: Platform,
        ws_url: impl Into<String>,
    ) -> Self {
        Self {
            machine_id: machine_id.into(),
            hub_id: hub_id.into(),
            platform,
            node_version: env!("CARGO_PKG_VERSION").to_string(),
            ws_url: ws_url.into(),
            proxy_mode: ProxyMode::Auto,
            idle_heartbeat: Duration::from_secs(30),
            active_heartbeat: Duration::from_secs(5),
            heartbeat_abort_timeout: Duration::from_secs(5),
            idle_heartbeat_timeout: Duration::from_secs(10),
            reconnect_initial_backoff: Duration::from_millis(500),
            reconnect_max_backoff: Duration::from_secs(30),
            connect_timeout: Duration::from_secs(10),
            handshake_timeout: Duration::from_secs(10),
            call_id_ttl: DEFAULT_CALL_ID_TTL,
            dedup_max_entries: DEFAULT_DEDUP_MAX_ENTRIES,
            dedup_max_bytes: DEFAULT_DEDUP_MAX_BYTES,
            max_result_frame_bytes: MAX_RESULT_FRAME_BYTES,
            credentials_path: None,
            paused: false,
            update: None,
        }
    }
}

#[derive(Debug, Default)]
struct ActiveBot {
    name: String,
    avatar: Option<String>,
    count: usize,
    /// Order of the latest call start; the highest is the most recent bot.
    seq: u64,
    idle_since: Option<Instant>,
}

/// How long a bot stays listed after its last call, so the window can hold it
/// across back-to-back calls.
const PRESENCE_LINGER: Duration = Duration::from_secs(10);

/// A bot working on this computer now or a moment ago.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct BotPresence {
    pub id: String,
    pub name: String,
    pub avatar: Option<String>,
    pub busy: bool,
    /// Milliseconds since its last call ended; 0 while busy.
    pub idle_ms: u64,
    pub seq: u64,
}

#[derive(Debug, Default)]
pub struct NodeMetrics {
    pub connected: AtomicBool,
    pub revoked: AtomicBool,
    pub paused: AtomicBool,
    pub connect_count: AtomicU64,
    pub pongs_received: AtomicU64,
    pub calls_started: AtomicU64,
    pub calls_executed: AtomicU64,
    pub calls_cancelled: AtomicU64,
    pub calls_timeout: AtomicU64,
    pub calls_aborted_heartbeat: AtomicU64,
    pub calls_rejected_local: AtomicU64,
    pub calls_busy: AtomicU64,
    pub calls_paused: AtomicU64,
    pub calls_too_large: AtomicU64,
    pub security_rejections: AtomicU64,
    pub duplicates_replayed: AtomicU64,
    active_bots: StdMutex<BTreeMap<String, ActiveBot>>,
    bot_seq: AtomicU64,
}

impl NodeMetrics {
    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
    }

    /// Bots with a call in flight right now, sorted for a stable tray label.
    pub fn active_bots(&self) -> Vec<String> {
        let guard = self
            .active_bots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut names: Vec<String> = guard
            .values()
            .filter(|bot| bot.count > 0)
            .map(|bot| bot.name.clone())
            .collect();
        names.sort();
        names.dedup();
        names
    }

    /// Busy and recently busy bots, most recently started first.
    pub fn bot_presence(&self) -> Vec<BotPresence> {
        let mut guard = self
            .active_bots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.retain(|_, bot| {
            bot.count > 0
                || bot
                    .idle_since
                    .is_some_and(|at| at.elapsed() < PRESENCE_LINGER)
        });
        let mut presence: Vec<BotPresence> = guard
            .iter()
            .map(|(id, bot)| BotPresence {
                id: id.clone(),
                name: bot.name.clone(),
                avatar: bot.avatar.clone(),
                busy: bot.count > 0,
                idle_ms: match bot.idle_since {
                    Some(at) if bot.count == 0 => at.elapsed().as_millis() as u64,
                    _ => 0,
                },
                seq: bot.seq,
            })
            .collect();
        presence.sort_by_key(|bot| std::cmp::Reverse(bot.seq));
        presence
    }

    fn add_active_bot(&self, bot_id: &str, display_name: &str, avatar: Option<&str>) {
        let mut guard = self
            .active_bots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let bot = guard.entry(bot_id.to_string()).or_default();
        bot.name = display_name.to_string();
        bot.avatar = avatar.map(str::to_string);
        bot.seq = self.bot_seq.fetch_add(1, Ordering::SeqCst) + 1;
        bot.idle_since = None;
        bot.count += 1;
    }

    fn remove_active_bot(&self, bot_id: &str) {
        let mut guard = self
            .active_bots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(bot) = guard.get_mut(bot_id) {
            bot.count = bot.count.saturating_sub(1);
            if bot.count == 0 {
                bot.idle_since = Some(Instant::now());
            }
        }
    }
}

enum ControlCmd {
    ForceDisconnect,
    SetPaused(bool),
    Shutdown,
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
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        bail!("timed out waiting for node to connect")
    }

    pub async fn wait_revoked(&self, timeout: Duration) -> Result<()> {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if self.metrics.revoked.load(Ordering::SeqCst) {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        bail!("timed out waiting for node to be revoked")
    }

    pub fn force_disconnect(&self) -> Result<()> {
        self.cmd_tx
            .send(ControlCmd::ForceDisconnect)
            .map_err(|_| anyhow!("node loop exited"))
    }

    /// Changes the local pause state. New calls are answered with the paused
    /// result, in-flight calls are stopped, and a fresh status is sent when the
    /// node is connected.
    pub fn set_paused(&self, paused: bool) {
        self.metrics.set_paused(paused);
        let _ = self.cmd_tx.send(ControlCmd::SetPaused(paused));
    }

    pub fn metrics(&self) -> Arc<NodeMetrics> {
        Arc::clone(&self.metrics)
    }

    pub async fn shutdown(&self) {
        let _ = self.cmd_tx.send(ControlCmd::Shutdown);
        if let Some(handle) = self.join.lock().await.take() {
            let _ = handle.await;
        }
    }

    pub async fn stop(self) {
        self.shutdown().await;
    }
}

/// Spawns the node loop. `NodeHandle::shutdown()` / `stop()` is the start/stop
/// surface used by the Tauri process.
#[allow(clippy::too_many_arguments)]
pub fn spawn_node(
    config: NodeConfig,
    identity: NodeIdentity,
    policy: Arc<dyn LocalPolicy>,
    executor: Arc<dyn ToolExecutor>,
    audit: Arc<AuditLog>,
    key_store: Arc<dyn KeyStore>,
    notices: Arc<ActivityNotifier>,
) -> NodeHandle {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let metrics = Arc::new(NodeMetrics::default());
    metrics.set_paused(config.paused);
    let metrics_clone = Arc::clone(&metrics);
    let join = tokio::spawn(async move {
        run_node_loop(
            config,
            identity,
            policy,
            executor,
            audit,
            key_store,
            notices,
            cmd_rx,
            metrics_clone,
        )
        .await;
    });
    NodeHandle {
        cmd_tx,
        metrics,
        join: Mutex::new(Some(join)),
    }
}

/// Exponential reconnect backoff with equal jitter: `jitter_fraction` in
/// `[0, 1]` maps the delay to `[cap * 0.5, cap]`.
pub fn backoff_delay(
    attempt: u32,
    initial: Duration,
    max: Duration,
    jitter_fraction: f64,
) -> Duration {
    let initial_ms = initial.as_millis().max(1);
    let max_ms = max.as_millis().max(1);
    let multiplier = 1u128.checked_shl(attempt.min(31)).unwrap_or(u128::MAX);
    let exp = initial_ms.saturating_mul(multiplier).min(max_ms);
    let fraction = jitter_fraction.clamp(0.0, 1.0);
    let factor = 0.5_f64 + 0.5_f64 * fraction;
    let ms = ((exp as f64) * factor).round().max(1.0) as u64;
    Duration::from_millis(ms.min(max_ms as u64))
}

#[derive(Clone)]
struct NodeContext {
    config: Arc<NodeConfig>,
    identity: Arc<NodeIdentity>,
    policy: Arc<dyn LocalPolicy>,
    executor: Arc<dyn ToolExecutor>,
    audit: Arc<AuditLog>,
    key_store: Arc<dyn KeyStore>,
    notices: Arc<ActivityNotifier>,
    metrics: Arc<NodeMetrics>,
}

enum SessionExit {
    Shutdown,
    Revoked,
    Disconnected { was_authenticated: bool },
}

#[allow(clippy::too_many_arguments)]
async fn run_node_loop(
    config: NodeConfig,
    identity: NodeIdentity,
    policy: Arc<dyn LocalPolicy>,
    executor: Arc<dyn ToolExecutor>,
    audit: Arc<AuditLog>,
    key_store: Arc<dyn KeyStore>,
    notices: Arc<ActivityNotifier>,
    mut cmd_rx: mpsc::UnboundedReceiver<ControlCmd>,
    metrics: Arc<NodeMetrics>,
) {
    let ctx = NodeContext {
        config: Arc::new(config),
        identity: Arc::new(identity),
        policy,
        executor,
        audit,
        key_store,
        notices,
        metrics: Arc::clone(&metrics),
    };
    let mut cache = ResultCache::new(
        ctx.config.call_id_ttl,
        ctx.config.dedup_max_entries,
        ctx.config.dedup_max_bytes,
    );
    let mut attempt: u32 = 0;

    loop {
        if metrics.revoked.load(Ordering::SeqCst) {
            break;
        }
        let exit = run_single_session(&ctx, &mut cache, &mut cmd_rx).await;
        metrics.connected.store(false, Ordering::SeqCst);

        match exit {
            SessionExit::Shutdown | SessionExit::Revoked => break,
            SessionExit::Disconnected { was_authenticated } => {
                if was_authenticated {
                    attempt = 0;
                }
                let jitter = rand::random::<f64>();
                let delay = backoff_delay(
                    attempt,
                    ctx.config.reconnect_initial_backoff,
                    ctx.config.reconnect_max_backoff,
                    jitter,
                );
                attempt = attempt.saturating_add(1);

                let sleep = tokio::time::sleep(delay);
                tokio::pin!(sleep);
                let mut shutdown = false;
                loop {
                    tokio::select! {
                        _ = &mut sleep => break,
                        cmd = cmd_rx.recv() => {
                            match cmd {
                                Some(ControlCmd::Shutdown) | None => {
                                    shutdown = true;
                                    break;
                                }
                                Some(ControlCmd::ForceDisconnect)
                                | Some(ControlCmd::SetPaused(_)) => {}
                            }
                        }
                    }
                }
                if shutdown {
                    break;
                }
            }
        }
    }
}

async fn report_changed(receiver: &mut Option<watch::Receiver<Report>>) -> Option<Report> {
    let Some(receiver) = receiver else {
        return std::future::pending().await;
    };
    receiver.changed().await.ok()?;
    Some(receiver.borrow_and_update().clone())
}

/// `update_info` when the capability is new to this connection, otherwise the
/// running update's `update_status`.
fn send_report(
    ctx: &NodeContext,
    out_tx: &mpsc::UnboundedSender<Frame>,
    sent: &mut Report,
    report: Report,
) {
    let Some(capability) = &report.capability else {
        return;
    };
    let m = ctx.config.machine_id.clone();
    if sent.capability != report.capability {
        let _ = out_tx.send(Frame::UpdateInfo {
            m,
            remote: capability.remote,
            reason: capability.reason,
            target: capability.target.clone(),
            job: report.job.clone(),
        });
    } else if sent.job != report.job
        && let Some(job) = report.job.clone()
    {
        let _ = out_tx.send(Frame::UpdateStatus { m, job });
    }
    *sent = report;
}

fn build_status_frame(config: &NodeConfig, paused: bool, snapshot: &ToolSnapshot) -> Frame {
    Frame::Status {
        m: config.machine_id.clone(),
        paused,
        tools_hash: snapshot.tools_hash.clone(),
        tools: snapshot.tools.clone(),
    }
}

async fn send_frame(ws: &mut NodeWsStream, frame: &Frame) -> Result<()> {
    let json = frame
        .to_json_string()
        .map_err(|err| anyhow!("could not serialize frame: {err}"))?;
    ws.send(Message::Text(json.into()))
        .await
        .map_err(|err| anyhow!("WebSocket send failed: {err}"))
}

async fn connect_and_authenticate(
    ctx: &NodeContext,
) -> Result<(NodeWsStream, watch::Receiver<u64>)> {
    let connect = connect_outbound_ws(&ctx.config.ws_url, &ctx.config.proxy_mode);
    let (mut ws, _resolved_proxy) = tokio::time::timeout(ctx.config.connect_timeout, connect)
        .await
        .map_err(|_| anyhow!("connect timed out"))??;

    let hello = Frame::Hello {
        m: ctx.config.machine_id.clone(),
        hub_id: ctx.config.hub_id.clone(),
        platform: ctx.config.platform,
        node_version: ctx.config.node_version.clone(),
    };
    send_frame(&mut ws, &hello).await?;

    let incoming = tokio::time::timeout(ctx.config.handshake_timeout, ws.next())
        .await
        .map_err(|_| anyhow!("challenge timed out"))?;
    let text = match incoming {
        Some(Ok(Message::Text(text))) => text,
        Some(Ok(Message::Close(_))) | None => bail!("connection closed before challenge"),
        Some(Ok(_)) => {
            ctx.metrics
                .security_rejections
                .fetch_add(1, Ordering::SeqCst);
            bail!("expected text challenge frame");
        }
        Some(Err(err)) => bail!("WebSocket error before challenge: {err}"),
    };
    let nonce = match Frame::from_json_str(&text) {
        Ok(Frame::Challenge { nonce }) => nonce,
        Ok(_) => {
            ctx.metrics
                .security_rejections
                .fetch_add(1, Ordering::SeqCst);
            bail!("expected challenge frame");
        }
        Err(err) => {
            ctx.metrics
                .security_rejections
                .fetch_add(1, Ordering::SeqCst);
            bail!("invalid challenge frame: {err}");
        }
    };

    let sig = ctx
        .identity
        .sign_challenge(&nonce, &ctx.config.machine_id, &ctx.config.hub_id);
    send_frame(&mut ws, &Frame::Auth { sig }).await?;

    // Subscribe before taking the snapshot so no local policy change is missed.
    let mut policy_rx = ctx.policy.subscribe();
    let _ = policy_rx.borrow_and_update();
    let snapshot = ctx.policy.snapshot();
    send_frame(
        &mut ws,
        &build_status_frame(&ctx.config, ctx.metrics.is_paused(), &snapshot),
    )
    .await?;

    Ok((ws, policy_rx))
}

struct InFlightCall {
    fingerprint: String,
    bot_id: String,
    bot: String,
    origin: Origin,
    tool_name: String,
    argument_summary: String,
    started: Instant,
    deadline: Option<Instant>,
    cancel: CancelToken,
    join: JoinHandle<()>,
    duplicate_waiters: usize,
    /// Held while the call runs so an update waits for it.
    _work: Option<WorkGuard>,
}

struct CallCompletion {
    call_id: String,
    outcome: ExecutionOutcome,
}

#[allow(clippy::too_many_arguments)]
fn write_audit_with_result(
    ctx: &NodeContext,
    bot: &str,
    origin: Origin,
    call_id: &str,
    tool: &str,
    argument_summary: &str,
    local_decision: &str,
    result: &str,
    duration_ms: u64,
    error: Option<&str>,
) {
    let record = AuditRecord {
        timestamp: ctx.audit.now_ms(),
        bot: bot.to_string(),
        origin,
        call_id: call_id.to_string(),
        tool: tool.to_string(),
        argument_summary: argument_summary.to_string(),
        local_decision: local_decision.to_string(),
        result: result.to_string(),
        duration_ms,
        error: error.map(str::to_string),
    };
    let _ = ctx.audit.append(&record);
}

#[allow(clippy::too_many_arguments)]
fn write_audit(
    ctx: &NodeContext,
    bot: &str,
    origin: Origin,
    call_id: &str,
    tool: &str,
    argument_summary: &str,
    local_decision: &str,
    status: ResultStatus,
    duration_ms: u64,
    error: Option<&str>,
) {
    write_audit_with_result(
        ctx,
        bot,
        origin,
        call_id,
        tool,
        argument_summary,
        local_decision,
        status_label(status),
        duration_ms,
        error,
    );
}

fn build_simple_result(
    ctx: &NodeContext,
    call_id: &str,
    status: ResultStatus,
    error: Option<String>,
) -> Frame {
    Frame::Result {
        m: ctx.config.machine_id.clone(),
        id: call_id.to_string(),
        status,
        ms: 0,
        mcp: None,
        error,
    }
}

/// Gives a cooperative executor a short grace period to observe the
/// cancellation token, then aborts the future if it ignores cancellation.
fn spawn_cancel_reaper(mut join: JoinHandle<()>) {
    if join.is_finished() {
        return;
    }
    tokio::spawn(async move {
        tokio::select! {
            _ = &mut join => {}
            _ = tokio::time::sleep(Duration::from_millis(100)) => join.abort(),
        }
    });
}

fn finalize_call(
    ctx: &NodeContext,
    cache: &mut ResultCache,
    out_tx: &mpsc::UnboundedSender<Frame>,
    call_id: String,
    meta: InFlightCall,
    outcome: ExecutionOutcome,
) {
    finalize_call_with_audit_label(ctx, cache, out_tx, call_id, meta, outcome, None);
}

fn finalize_call_with_audit_label(
    ctx: &NodeContext,
    cache: &mut ResultCache,
    out_tx: &mpsc::UnboundedSender<Frame>,
    call_id: String,
    meta: InFlightCall,
    outcome: ExecutionOutcome,
    audit_result: Option<&str>,
) {
    let outcome_status = outcome.status;
    ctx.metrics.remove_active_bot(&meta.bot_id);
    let InFlightCall {
        fingerprint,
        bot,
        origin,
        tool_name,
        argument_summary,
        started,
        duplicate_waiters,
        join,
        ..
    } = meta;
    let ms = started.elapsed().as_millis() as u64;
    let mcp = outcome.mcp.map(|mut resp| {
        resp.id = Some(JsonRpcId::String(call_id.clone()));
        resp
    });
    let raw_frame = Frame::Result {
        m: ctx.config.machine_id.clone(),
        id: call_id.clone(),
        status: outcome.status,
        ms,
        mcp,
        error: outcome.error,
    };
    let (frame, json) = encode_result_with_cap(raw_frame, ctx.config.max_result_frame_bytes);
    let (final_status, final_error) = match &frame {
        Frame::Result { status, error, .. } => (*status, error.clone()),
        _ => (outcome.status, None),
    };
    if final_status == ResultStatus::TooLarge {
        ctx.metrics.calls_too_large.fetch_add(1, Ordering::SeqCst);
    }
    cache.store(
        call_id.clone(),
        fingerprint,
        frame.clone(),
        json.len(),
        Instant::now(),
    );
    let audit_result = match audit_result {
        Some(label) if final_status == outcome_status => label,
        _ => status_label(final_status),
    };
    write_audit_with_result(
        ctx,
        &bot,
        origin,
        &call_id,
        &tool_name,
        &argument_summary,
        "allow",
        audit_result,
        ms,
        final_error.as_deref(),
    );
    spawn_cancel_reaper(join);
    let sends = 1 + duplicate_waiters;
    for _ in 0..sends {
        let _ = out_tx.send(frame.clone());
    }
    if duplicate_waiters > 0 {
        ctx.metrics
            .duplicates_replayed
            .fetch_add(duplicate_waiters as u64, Ordering::SeqCst);
    }
}

fn stop_in_flight_paused(
    ctx: &NodeContext,
    cache: &mut ResultCache,
    out_tx: &mpsc::UnboundedSender<Frame>,
    in_flight: &mut HashMap<String, InFlightCall>,
) -> usize {
    let ids: Vec<String> = in_flight.keys().cloned().collect();
    let mut stopped = 0usize;
    for id in ids {
        if let Some(call) = in_flight.remove(&id) {
            call.cancel.cancel();
            finalize_call_with_audit_label(
                ctx,
                cache,
                out_tx,
                id,
                call,
                ExecutionOutcome::error(
                    ResultStatus::Cancelled,
                    "Stopped while running on this computer; the call may have partly finished and tinybots is now paused. Press Resume to accept calls",
                ),
                Some("stopped"),
            );
            stopped += 1;
        }
    }
    stopped
}

fn abort_in_flight(
    ctx: &NodeContext,
    cache: &mut ResultCache,
    in_flight: &mut HashMap<String, InFlightCall>,
    error: &str,
) -> usize {
    let ids: Vec<String> = in_flight.keys().cloned().collect();
    let mut aborted = 0usize;
    for id in ids {
        if let Some(call) = in_flight.remove(&id) {
            call.cancel.cancel();
            ctx.metrics.remove_active_bot(&call.bot_id);
            spawn_cancel_reaper(call.join);
            let ms = call.started.elapsed().as_millis() as u64;
            cache.store_tombstone(id.clone(), call.fingerprint.clone(), Instant::now());
            write_audit(
                ctx,
                &call.bot,
                call.origin,
                &id,
                &call.tool_name,
                &call.argument_summary,
                "allow",
                ResultStatus::Cancelled,
                ms,
                Some(error),
            );
            aborted += 1;
        }
    }
    aborted
}

async fn run_single_session(
    ctx: &NodeContext,
    cache: &mut ResultCache,
    cmd_rx: &mut mpsc::UnboundedReceiver<ControlCmd>,
) -> SessionExit {
    let Ok((mut ws, mut policy_rx)) = connect_and_authenticate(ctx).await else {
        return SessionExit::Disconnected {
            was_authenticated: false,
        };
    };
    ctx.metrics.connected.store(true, Ordering::SeqCst);
    ctx.metrics.connect_count.fetch_add(1, Ordering::SeqCst);

    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Frame>();
    let (done_tx, mut done_rx) = mpsc::unbounded_channel::<CallCompletion>();
    let mut in_flight: HashMap<String, InFlightCall> = HashMap::new();
    let mut oldest_unanswered_ping: Option<Instant> = None;
    let mut last_ping_sent_at = Instant::now();
    let mut policy_watch_open = true;
    // Nothing about updates is sent until the Hub says it understands it: an
    // older Hub closes the connection on frames it does not know.
    let mut hub_takes_updates = false;
    let mut report_rx = ctx.config.update.as_ref().map(|link| link.subscribe());
    let mut sent_report = Report::default();
    let mut tick = tokio::time::interval(Duration::from_millis(20));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    let exit = loop {
        tokio::select! {
            Some(out_frame) = out_rx.recv() => {
                if send_frame(&mut ws, &out_frame).await.is_err() {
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
                    Some(ControlCmd::SetPaused(paused)) => {
                        ctx.metrics.set_paused(paused);
                        if paused {
                            stop_in_flight_paused(ctx, cache, &out_tx, &mut in_flight);
                        }
                        let snapshot = ctx.policy.snapshot();
                        let _ = out_tx.send(build_status_frame(&ctx.config, paused, &snapshot));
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
                            ctx.metrics.security_rejections.fetch_add(1, Ordering::SeqCst);
                            continue;
                        };
                        if let Err(rejection) = validate_authenticated_inbound(&frame, &ctx.config.machine_id) {
                            ctx.metrics.security_rejections.fetch_add(1, Ordering::SeqCst);
                            if rejection.is_connection_fatal() {
                                let _ = ws.close(None).await;
                                break SessionExit::Disconnected { was_authenticated: true };
                            }
                            continue;
                        }
                        match frame {
                            Frame::Pong { .. } => {
                                oldest_unanswered_ping = None;
                                ctx.metrics.pongs_received.fetch_add(1, Ordering::SeqCst);
                            }
                            Frame::Ping { ts } => {
                                oldest_unanswered_ping = None;
                                let _ = out_tx.send(Frame::Pong { ts });
                            }
                            Frame::HubFeatures { remote_update } => {
                                hub_takes_updates = remote_update;
                                if remote_update && let Some(link) = &ctx.config.update {
                                    send_report(ctx, &out_tx, &mut sent_report, link.report());
                                }
                            }
                            Frame::Update { id, version, .. } => {
                                if hub_takes_updates && let Some(link) = &ctx.config.update {
                                    link.request(id, version);
                                }
                            }
                            Frame::Revoked { .. } => {
                                abort_in_flight(ctx, cache, &mut in_flight, "Call aborted: machine revoked");
                                let _ = ctx.key_store.delete_private_key();
                                if let Some(path) = &ctx.config.credentials_path {
                                    let _ = std::fs::remove_file(path);
                                }
                                ctx.metrics.revoked.store(true, Ordering::SeqCst);
                                let _ = ws.close(None).await;
                                break SessionExit::Revoked;
                            }
                            Frame::Cancel { id, .. } => {
                                if let Some(call) = in_flight.remove(&id) {
                                    call.cancel.cancel();
                                    ctx.metrics.calls_cancelled.fetch_add(1, Ordering::SeqCst);
                                    finalize_call(
                                        ctx,
                                        cache,
                                        &out_tx,
                                        id,
                                        call,
                                        ExecutionOutcome::error(ResultStatus::Cancelled, "Cancelled by Hub"),
                                    );
                                }
                            }
                            Frame::Call { id, bot, bot_name, bot_avatar, origin, deadline_ms, mcp, .. } => {
                                handle_call(
                                    ctx,
                                    cache,
                                    &out_tx,
                                    &done_tx,
                                    &mut in_flight,
                                    id,
                                    bot,
                                    bot_name,
                                    bot_avatar,
                                    origin,
                                    deadline_ms,
                                    mcp,
                                    &mut oldest_unanswered_ping,
                                    &mut last_ping_sent_at,
                                );
                            }
                            _ => {}
                        }
                    }
                    Message::Close(_) => break SessionExit::Disconnected { was_authenticated: true },
                    Message::Ping(payload) => {
                        let _ = ws.send(Message::Pong(payload)).await;
                    }
                    Message::Pong(_) => {
                        oldest_unanswered_ping = None;
                    }
                    _ => {}
                }
            }
            Some(done) = done_rx.recv() => {
                let Some(call) = in_flight.remove(&done.call_id) else {
                    continue;
                };
                ctx.metrics.calls_executed.fetch_add(1, Ordering::SeqCst);
                finalize_call(ctx, cache, &out_tx, done.call_id, call, done.outcome);
            }
            _ = tick.tick() => {
                let now = Instant::now();
                let expired_ids: Vec<String> = in_flight
                    .iter()
                    .filter_map(|(id, call)| {
                        call.deadline.map(|deadline| (id.clone(), deadline))
                    })
                    .filter(|(_, deadline)| now >= *deadline)
                    .map(|(id, _)| id)
                    .collect();
                for id in expired_ids {
                    if let Some(call) = in_flight.remove(&id) {
                        call.cancel.cancel();
                        ctx.metrics.calls_timeout.fetch_add(1, Ordering::SeqCst);
                        finalize_call(
                            ctx,
                            cache,
                            &out_tx,
                            id,
                            call,
                            ExecutionOutcome::error(ResultStatus::Timeout, "Deadline exceeded"),
                        );
                    }
                }

                let has_in_flight = !in_flight.is_empty();
                if let Some(sent_at) = oldest_unanswered_ping {
                    let timeout = if has_in_flight {
                        ctx.config.heartbeat_abort_timeout
                    } else {
                        ctx.config.idle_heartbeat_timeout
                    };
                    if now.duration_since(sent_at) >= timeout {
                        if has_in_flight {
                            let aborted = abort_in_flight(
                                ctx,
                                cache,
                                &mut in_flight,
                                "Call aborted: heartbeat lost",
                            );
                            ctx.metrics
                                .calls_aborted_heartbeat
                                .fetch_add(aborted as u64, Ordering::SeqCst);
                        }
                        let _ = ws.close(None).await;
                        break SessionExit::Disconnected { was_authenticated: true };
                    }
                }

                let interval = if has_in_flight {
                    ctx.config.active_heartbeat
                } else {
                    ctx.config.idle_heartbeat
                };
                if now.duration_since(last_ping_sent_at) >= interval {
                    // Always static `{"t":"ping"}` with no `ts` (v7 §11 / Phase 0).
                    let _ = out_tx.send(Frame::Ping { ts: None });
                    last_ping_sent_at = now;
                    if oldest_unanswered_ping.is_none() {
                        oldest_unanswered_ping = Some(now);
                    }
                }
            }
            changed = report_changed(&mut report_rx), if hub_takes_updates => {
                match changed {
                    Some(report) => send_report(ctx, &out_tx, &mut sent_report, report),
                    None => report_rx = None,
                }
            }
            res = policy_rx.changed(), if policy_watch_open => {
                match res {
                    Ok(()) => {
                        let snapshot = ctx.policy.snapshot();
                        let _ = out_tx.send(build_status_frame(
                            &ctx.config,
                            ctx.metrics.is_paused(),
                            &snapshot,
                        ));
                    }
                    Err(_) => policy_watch_open = false,
                }
            }
        }
    };

    if !in_flight.is_empty() {
        abort_in_flight(
            ctx,
            cache,
            &mut in_flight,
            "Call aborted: connection closed",
        );
    }
    exit
}

#[allow(clippy::too_many_arguments)]
fn handle_call(
    ctx: &NodeContext,
    cache: &mut ResultCache,
    out_tx: &mpsc::UnboundedSender<Frame>,
    done_tx: &mpsc::UnboundedSender<CallCompletion>,
    in_flight: &mut HashMap<String, InFlightCall>,
    id: String,
    bot: String,
    bot_name: Option<String>,
    bot_avatar: Option<String>,
    origin: Origin,
    deadline_ms: Option<u64>,
    mcp: McpToolsCallRequest,
    oldest_unanswered_ping: &mut Option<Instant>,
    last_ping_sent_at: &mut Instant,
) {
    let tool_name = mcp.params.name.clone();
    let arguments = mcp.params.arguments.clone();
    let summary = argument_summary(&tool_name, arguments.as_ref());
    let fingerprint = call_fingerprint(&bot, origin, deadline_ms, &mcp);
    let bot_display = display_bot_name(&bot, bot_name.as_deref());
    let now = Instant::now();

    if ctx.metrics.is_paused() {
        ctx.metrics.calls_paused.fetch_add(1, Ordering::SeqCst);
        let error = "tinybots is paused on this computer; the call was refused before it started and was not run. Press Resume to accept calls".to_string();
        write_audit(
            ctx,
            &bot_display,
            origin,
            &id,
            &tool_name,
            &summary,
            "reject",
            ResultStatus::Paused,
            0,
            Some(&error),
        );
        let _ = out_tx.send(build_simple_result(
            ctx,
            &id,
            ResultStatus::Paused,
            Some(error),
        ));
        return;
    }

    match cache.lookup(&id, &fingerprint, now) {
        CacheLookup::Cached(frame) => {
            let frame = *frame;
            ctx.metrics
                .duplicates_replayed
                .fetch_add(1, Ordering::SeqCst);
            let (status, error) = match &frame {
                Frame::Result { status, error, .. } => (*status, error.clone()),
                _ => (ResultStatus::Ok, None),
            };
            write_audit(
                ctx,
                &bot_display,
                origin,
                &id,
                &tool_name,
                &summary,
                "dedup",
                status,
                0,
                error.as_deref(),
            );
            let _ = out_tx.send(frame);
            return;
        }
        CacheLookup::Tombstone => {
            let error = "Duplicate call_id: cached result was evicted from bounded memory; not re-executing".to_string();
            write_audit(
                ctx,
                &bot_display,
                origin,
                &id,
                &tool_name,
                &summary,
                "reject",
                ResultStatus::RejectedLocal,
                0,
                Some(&error),
            );
            let _ = out_tx.send(build_simple_result(
                ctx,
                &id,
                ResultStatus::RejectedLocal,
                Some(error),
            ));
            return;
        }
        CacheLookup::Conflict => {
            let error = "call_id already used with different content".to_string();
            write_audit(
                ctx,
                &bot_display,
                origin,
                &id,
                &tool_name,
                &summary,
                "reject",
                ResultStatus::RejectedLocal,
                0,
                Some(&error),
            );
            let _ = out_tx.send(build_simple_result(
                ctx,
                &id,
                ResultStatus::RejectedLocal,
                Some(error),
            ));
            return;
        }
        CacheLookup::Miss => {}
    }

    if let Some(existing) = in_flight.get_mut(&id) {
        if existing.fingerprint != fingerprint {
            let error = "call_id already in flight with different content".to_string();
            write_audit(
                ctx,
                &bot_display,
                origin,
                &id,
                &tool_name,
                &summary,
                "reject",
                ResultStatus::RejectedLocal,
                0,
                Some(&error),
            );
            let _ = out_tx.send(build_simple_result(
                ctx,
                &id,
                ResultStatus::RejectedLocal,
                Some(error),
            ));
        } else {
            existing.duplicate_waiters += 1;
        }
        return;
    }

    // Every call is judged by the local policy at execution time (v7 §5.2, §9.1).
    let decision = ctx.policy.evaluate(&tool_name, arguments.as_ref());
    if let Decision::Reject { reason } = decision {
        ctx.metrics
            .calls_rejected_local
            .fetch_add(1, Ordering::SeqCst);
        write_audit(
            ctx,
            &bot_display,
            origin,
            &id,
            &tool_name,
            &summary,
            "reject",
            ResultStatus::RejectedLocal,
            0,
            Some(&reason),
        );
        let _ = out_tx.send(build_simple_result(
            ctx,
            &id,
            ResultStatus::RejectedLocal,
            Some(reason),
        ));
        // A stale Hub tool-list cache causes at most one rejected call; report the current list now.
        let snapshot = ctx.policy.snapshot();
        let _ = out_tx.send(build_status_frame(
            &ctx.config,
            ctx.metrics.is_paused(),
            &snapshot,
        ));
        return;
    }

    let limit = ctx.policy.concurrency();
    if limit == 0 || in_flight.len() >= limit {
        ctx.metrics.calls_busy.fetch_add(1, Ordering::SeqCst);
        let error = "Local concurrency limit reached".to_string();
        write_audit(
            ctx,
            &bot_display,
            origin,
            &id,
            &tool_name,
            &summary,
            "reject",
            ResultStatus::Busy,
            0,
            Some(&error),
        );
        let _ = out_tx.send(build_simple_result(
            ctx,
            &id,
            ResultStatus::Busy,
            Some(error),
        ));
        return;
    }

    cache.prune(now);
    if cache.len() + in_flight.len() >= ctx.config.dedup_max_entries {
        ctx.metrics.calls_busy.fetch_add(1, Ordering::SeqCst);
        let error = "Local idempotency cache is full; retry later".to_string();
        write_audit(
            ctx,
            &bot_display,
            origin,
            &id,
            &tool_name,
            &summary,
            "reject",
            ResultStatus::Busy,
            0,
            Some(&error),
        );
        let _ = out_tx.send(build_simple_result(
            ctx,
            &id,
            ResultStatus::Busy,
            Some(error),
        ));
        return;
    }

    let work = match ctx.config.update.as_ref().map(|link| link.gate.enter()) {
        Some(None) => {
            ctx.metrics.calls_busy.fetch_add(1, Ordering::SeqCst);
            let error = INSTALLING_REFUSAL.to_string();
            write_audit(
                ctx,
                &bot_display,
                origin,
                &id,
                &tool_name,
                &summary,
                "reject",
                ResultStatus::Busy,
                0,
                Some(&error),
            );
            let _ = out_tx.send(build_simple_result(
                ctx,
                &id,
                ResultStatus::Busy,
                Some(error),
            ));
            return;
        }
        Some(guard) => guard,
        None => None,
    };

    // The first allowed call after a long quiet period tells the person at this
    // computer that a bot has started (v7 §5.1). Refused, paused, busy,
    // duplicate and replayed calls return above and never raise a notice. The
    // notice carries the bot's display name only and never blocks the call.
    ctx.notices.record_action(&bot_display);

    if in_flight.is_empty() {
        // An idle ping may still be outstanding; start a fresh active window now.
        *oldest_unanswered_ping = None;
        *last_ping_sent_at = now.checked_sub(ctx.config.active_heartbeat).unwrap_or(now);
    }

    let cancel = CancelToken::new();
    let request = ExecutionRequest {
        call_id: id.clone(),
        bot: bot.clone(),
        origin,
        tool_name: tool_name.clone(),
        arguments,
        mcp,
        cancel: cancel.clone(),
    };
    let executor = Arc::clone(&ctx.executor);
    let done_tx_task = done_tx.clone();
    let task_call_id = id.clone();
    let join = tokio::spawn(async move {
        let outcome = executor.execute(request).await;
        let _ = done_tx_task.send(CallCompletion {
            call_id: task_call_id,
            outcome,
        });
    });
    let deadline = deadline_ms.and_then(|ms| now.checked_add(Duration::from_millis(ms)));
    ctx.metrics
        .add_active_bot(&bot, &bot_display, bot_avatar.as_deref());
    in_flight.insert(
        id,
        InFlightCall {
            fingerprint,
            bot_id: bot,
            bot: bot_display,
            origin,
            tool_name,
            argument_summary: summary,
            started: now,
            deadline,
            cancel,
            join,
            duplicate_waiters: 0,
            _work: work,
        },
    );
    ctx.metrics.calls_started.fetch_add(1, Ordering::SeqCst);
}

/// Helper used by integration tests to build a tool descriptor.
pub fn sample_tool(
    name: &str,
    description: &str,
    kind: tinybots_protocol::ToolKind,
    readonly: bool,
) -> ToolDescriptor {
    let mut props = serde_json::Map::new();
    props.insert("x".to_string(), serde_json::json!({ "type": "number" }));
    let mut schema = serde_json::Map::new();
    schema.insert("type".to_string(), serde_json::json!("object"));
    schema.insert("properties".to_string(), serde_json::Value::Object(props));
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

/// Helper used by integration tests to build an MCP `tools/call` request.
pub fn dummy_call_request(
    tool_name: &str,
    arguments: serde_json::Map<String, serde_json::Value>,
) -> McpToolsCallRequest {
    McpToolsCallRequest {
        jsonrpc: "2.0".to_string(),
        id: JsonRpcId::Number(1),
        method: "tools/call".to_string(),
        params: tinybots_protocol::McpToolsCallParams {
            name: tool_name.to_string(),
            arguments: Some(arguments),
            extra: Default::default(),
        },
        extra: Default::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presence_lists_the_newest_bot_first_and_keeps_it_after_its_call() {
        let metrics = NodeMetrics::default();
        metrics.add_active_bot("b1", "Sunny", Some("mint-deep"));
        metrics.add_active_bot("b2", "Pip", None);
        metrics.remove_active_bot("b1");

        let presence = metrics.bot_presence();
        let ids: Vec<&str> = presence.iter().map(|bot| bot.id.as_str()).collect();
        assert_eq!(ids, ["b2", "b1"]);
        assert!(presence[0].busy);
        assert!(!presence[1].busy);
        assert_eq!(presence[1].avatar.as_deref(), Some("mint-deep"));
        // A finished bot no longer counts as working for the tray.
        assert_eq!(metrics.active_bots(), ["Pip"]);
    }

    #[test]
    fn bot_display_name_falls_back_and_limits_length() {
        assert_eq!(display_bot_name("bot_c198", None), "bot_c198");
        assert_eq!(display_bot_name("bot_c198", Some("  Sunny  ")), "Sunny");
        assert_eq!(display_bot_name("bot_c198", Some(" \n\t ")), "bot_c198");
        assert_eq!(display_bot_name("bot_c198", Some("A\nB\0C")), "A B C");
        let long = "x".repeat(200);
        assert_eq!(
            display_bot_name("bot_c198", Some(&long)).chars().count(),
            MAX_BOT_NAME_CHARS
        );
    }

    #[test]
    fn backoff_is_exponential_and_jittered() {
        let initial = Duration::from_millis(100);
        let max = Duration::from_millis(1000);
        assert_eq!(
            backoff_delay(0, initial, max, 0.0),
            Duration::from_millis(50)
        );
        assert_eq!(
            backoff_delay(0, initial, max, 1.0),
            Duration::from_millis(100)
        );
        assert_eq!(
            backoff_delay(1, initial, max, 1.0),
            Duration::from_millis(200)
        );
        assert_eq!(
            backoff_delay(2, initial, max, 1.0),
            Duration::from_millis(400)
        );
        assert_eq!(
            backoff_delay(10, initial, max, 1.0),
            Duration::from_millis(1000)
        );
        assert_eq!(
            backoff_delay(10, initial, max, 0.0),
            Duration::from_millis(500)
        );
    }
}
