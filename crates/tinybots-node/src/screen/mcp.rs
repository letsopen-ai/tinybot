//! Newline-delimited JSON-RPC 2.0 MCP client for `cua-driver mcp --embedded`,
//! with a background reader so `notifications/cancelled` can be written while
//! a `tools/call` response is still pending.

use std::collections::BTreeMap;
use std::collections::HashMap;
use std::fmt;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, Weak};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{Mutex, oneshot, watch};

use crate::executor::CancelToken;

#[derive(Debug)]
pub enum McpError {
    Io(String),
    Closed,
    Protocol(String),
    Cancelled,
    Rpc {
        code: i64,
        message: String,
        data: Option<Value>,
    },
}

impl fmt::Display for McpError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(message) => write!(f, "MCP proxy I/O error: {message}"),
            Self::Closed => write!(f, "MCP proxy closed unexpectedly"),
            Self::Protocol(message) => write!(f, "invalid MCP response: {message}"),
            Self::Cancelled => write!(f, "call cancelled"),
            Self::Rpc {
                code,
                message,
                data,
            } => {
                write!(f, "JSON-RPC error (code={code}): {message}")?;
                if let Some(data) = data {
                    write!(f, " data={data}")?;
                }
                Ok(())
            }
        }
    }
}

impl std::error::Error for McpError {}

impl From<std::io::Error> for McpError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err.to_string())
    }
}

impl From<serde_json::Error> for McpError {
    fn from(err: serde_json::Error) -> Self {
        Self::Protocol(err.to_string())
    }
}

type PendingMap = HashMap<u64, oneshot::Sender<Result<Value, McpError>>>;

pub struct McpClient {
    child: StdMutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    next_id: AtomicU64,
    pending: StdMutex<PendingMap>,
    closed: AtomicBool,
    closed_tx: watch::Sender<bool>,
}

impl McpClient {
    pub async fn spawn(
        binary_path: &Path,
        socket_path: &Path,
        host_bundle_id: &str,
        child_env: &BTreeMap<String, String>,
    ) -> Result<Arc<Self>, McpError> {
        let mut cmd = Command::new(binary_path);
        cmd.args([
            "mcp",
            "--embedded",
            "--socket",
            &socket_path.to_string_lossy(),
            "--host-bundle-id",
            host_bundle_id,
        ])
        .env_clear()
        .envs(child_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

        let mut child = cmd
            .spawn()
            .map_err(|err| McpError::Io(format!("failed to spawn cua-driver mcp: {err}")))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| McpError::Protocol("missing MCP proxy stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| McpError::Protocol("missing MCP proxy stdout".into()))?;
        if let Some(stderr) = child.stderr.take() {
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(_)) = lines.next_line().await {}
            });
        }

        let (closed_tx, _closed_rx) = watch::channel(false);
        let client = Arc::new(Self {
            child: StdMutex::new(Some(child)),
            stdin: Mutex::new(Some(stdin)),
            next_id: AtomicU64::new(1),
            pending: StdMutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
            closed_tx,
        });
        let weak = Arc::downgrade(&client);
        tokio::spawn(async move {
            read_loop(weak, BufReader::new(stdout)).await;
        });
        Ok(client)
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    /// Resolves once the MCP proxy exits or its stdout closes.
    pub async fn wait_closed(&self) {
        let mut rx = self.closed_tx.subscribe();
        if *rx.borrow_and_update() {
            return;
        }
        while rx.changed().await.is_ok() {
            if *rx.borrow_and_update() {
                return;
            }
        }
    }

    pub async fn initialize(&self) -> Result<Value, McpError> {
        let result = self
            .request(
                "initialize",
                json!({
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {
                        "name": "tinybots-node",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
            )
            .await?;
        self.notify("notifications/initialized", None).await?;
        Ok(result)
    }

    pub async fn tools_list(&self) -> Result<Value, McpError> {
        self.request("tools/list", json!({})).await
    }

    pub async fn call_tool(&self, name: &str, arguments: Value) -> Result<Value, McpError> {
        self.request(
            "tools/call",
            json!({
                "name": name,
                "arguments": arguments
            }),
        )
        .await
    }

    pub async fn call_tool_cancellable(
        &self,
        name: &str,
        arguments: Value,
        cancel: &CancelToken,
    ) -> Result<Value, McpError> {
        if cancel.is_cancelled() {
            return Err(McpError::Cancelled);
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let frame = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {
                "name": name,
                "arguments": arguments
            }
        });
        let mut rx = self.register_and_write(id, &frame).await?;
        tokio::select! {
            biased;
            result = &mut rx => match result {
                Ok(outcome) => outcome,
                Err(_) => Err(McpError::Closed),
            },
            _ = cancel.cancelled() => {
                let _ = self
                    .notify(
                        "notifications/cancelled",
                        Some(json!({
                            "requestId": id,
                            "reason": "cancelled by tinybots"
                        })),
                    )
                    .await;
                if let Ok(mut pending) = self.pending.lock() {
                    pending.remove(&id);
                }
                Err(McpError::Cancelled)
            }
        }
    }

    async fn request(&self, method: &str, params: Value) -> Result<Value, McpError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let frame = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        let rx = self.register_and_write(id, &frame).await?;
        match rx.await {
            Ok(outcome) => outcome,
            Err(_) => Err(McpError::Closed),
        }
    }

    async fn register_and_write(
        &self,
        id: u64,
        frame: &Value,
    ) -> Result<oneshot::Receiver<Result<Value, McpError>>, McpError> {
        if self.is_closed() {
            return Err(McpError::Closed);
        }
        let (tx, rx) = oneshot::channel();
        if let Ok(mut pending) = self.pending.lock() {
            pending.insert(id, tx);
        }
        if let Err(err) = self.write_frame(frame).await {
            if let Ok(mut pending) = self.pending.lock() {
                pending.remove(&id);
            }
            return Err(err);
        }
        Ok(rx)
    }

    pub async fn notify(&self, method: &str, params: Option<Value>) -> Result<(), McpError> {
        let mut frame = json!({
            "jsonrpc": "2.0",
            "method": method
        });
        if let Some(params) = params {
            frame["params"] = params;
        }
        self.write_frame(&frame).await
    }

    async fn write_frame(&self, frame: &Value) -> Result<(), McpError> {
        let encoded = serde_json::to_string(frame)?;
        let mut guard = self.stdin.lock().await;
        let Some(stdin) = guard.as_mut() else {
            return Err(McpError::Closed);
        };
        stdin.write_all(encoded.as_bytes()).await?;
        stdin.write_all(b"\n").await?;
        stdin.flush().await?;
        Ok(())
    }

    /// Orderly shutdown used when Screen is turned off or paused: close the
    /// proxy stdin first, wait briefly, then kill if it did not exit.
    pub async fn shutdown(&self) {
        {
            let mut guard = self.stdin.lock().await;
            if let Some(mut stdin) = guard.take() {
                let _ = stdin.shutdown().await;
            }
        }
        let child = self.child.lock().ok().and_then(|mut guard| guard.take());
        if let Some(mut child) = child
            && tokio::time::timeout(Duration::from_secs(1), child.wait())
                .await
                .is_err()
        {
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
        self.mark_closed();
    }

    /// Immediate kill used by tray Stop and crash cleanup.
    pub fn kill_now(&self) {
        if let Ok(mut guard) = self.stdin.try_lock() {
            guard.take();
        }
        let child = self.child.lock().ok().and_then(|mut guard| guard.take());
        if let Some(mut child) = child {
            let _ = child.start_kill();
            // `child` is dropped with `kill_on_drop(true)`.
        }
        self.mark_closed();
    }

    fn mark_closed(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.closed_tx.send_replace(true);
        let pending = self
            .pending
            .lock()
            .map(|mut pending| std::mem::take(&mut *pending))
            .unwrap_or_default();
        for (_, sender) in pending {
            let _ = sender.send(Err(McpError::Closed));
        }
    }
}

impl Drop for McpClient {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.stdin.try_lock() {
            guard.take();
        }
        if let Ok(mut guard) = self.child.lock()
            && let Some(mut child) = guard.take()
        {
            let _ = child.start_kill();
        }
    }
}

async fn read_loop(weak: Weak<McpClient>, mut reader: BufReader<ChildStdout>) {
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some(client) = weak.upgrade() else {
            break;
        };
        let Ok(message) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some(id) = message.get("id").and_then(Value::as_u64) else {
            continue;
        };
        let sender = client
            .pending
            .lock()
            .ok()
            .and_then(|mut pending| pending.remove(&id));
        let Some(sender) = sender else {
            continue;
        };
        let outcome = if let Some(error) = message.get("error") {
            Err(McpError::Rpc {
                code: error.get("code").and_then(Value::as_i64).unwrap_or(-32603),
                message: error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown JSON-RPC error")
                    .to_owned(),
                data: error.get("data").cloned(),
            })
        } else {
            Ok(message.get("result").cloned().unwrap_or(Value::Null))
        };
        let _ = sender.send(outcome);
    }
    if let Some(client) = weak.upgrade() {
        client.mark_closed();
    }
}
