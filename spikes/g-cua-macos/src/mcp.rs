//! Newline-delimited JSON-RPC 2.0 MCP stdio client speaking to
//! `cua-driver mcp --embedded --socket <private-path>`.

use std::collections::BTreeMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{json, Value};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use crate::host::HostError;

#[derive(Debug, Error)]
pub enum McpError {
    #[error("MCP proxy I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("MCP proxy exited unexpectedly (EOF)")]
    Closed,
    #[error("MCP request {id} timed out after {timeout:?}")]
    Timeout { id: u64, timeout: Duration },
    #[error("invalid JSON-RPC frame from MCP proxy: {0}")]
    InvalidJson(#[from] serde_json::Error),
    #[error("JSON-RPC error (code={code}): {message}")]
    Rpc { code: i64, message: String },
}

pub struct McpStdioClient {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    next_id: AtomicU64,
}

impl McpStdioClient {
    pub fn spawn(
        binary_path: &Path,
        socket_path: &Path,
        host_bundle_id: &str,
        child_env: &BTreeMap<String, String>,
    ) -> Result<Self, HostError> {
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

        let mut child = cmd.spawn().map_err(|source| HostError::Spawn {
            process: "cua-driver mcp --embedded",
            source,
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| HostError::Config("failed to open MCP proxy stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HostError::Config("failed to open MCP proxy stdout".into()))?;

        if let Some(stderr) = child.stderr.take() {
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(_)) = lines.next_line().await {}
            });
        }

        Ok(Self {
            child,
            stdin: Some(stdin),
            stdout: BufReader::new(stdout),
            next_id: AtomicU64::new(1),
        })
    }

    pub fn pid(&self) -> Option<u32> {
        self.child.id()
    }

    /// Perform standard MCP `initialize` + `notifications/initialized` handshake.
    pub async fn initialize(&mut self) -> Result<Value, McpError> {
        let result = self
            .request(
                "initialize",
                json!({
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {
                        "name": "tinybot-g-cua-macos-spike",
                        "version": "0.1.0"
                    }
                }),
                Duration::from_secs(10),
            )
            .await?;

        self.notify("notifications/initialized", None).await?;
        Ok(result)
    }

    /// Call MCP `tools/list` and return the raw result object.
    pub async fn tools_list(&mut self) -> Result<Value, McpError> {
        self.request("tools/list", json!({}), Duration::from_secs(10))
            .await
    }

    /// Call an MCP tool via `tools/call`.
    pub async fn call_tool(
        &mut self,
        name: &str,
        arguments: Value,
        timeout: Duration,
    ) -> Result<Value, McpError> {
        self.request(
            "tools/call",
            json!({
                "name": name,
                "arguments": arguments
            }),
            timeout,
        )
        .await
    }

    /// Write a `tools/call` request frame and return its request ID without awaiting the response.
    pub async fn send_tool_call(&mut self, name: &str, arguments: Value) -> Result<u64, McpError> {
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
        self.write_frame(&frame).await?;
        Ok(id)
    }

    /// Send an MCP `notifications/cancelled` notification for `request_id`.
    pub async fn send_cancelled(&mut self, request_id: u64, reason: &str) -> Result<(), McpError> {
        self.notify(
            "notifications/cancelled",
            Some(json!({
                "requestId": request_id,
                "reason": reason
            })),
        )
        .await
    }

    /// Wait for the JSON-RPC response matching `expected_id`.
    pub async fn read_response(
        &mut self,
        expected_id: u64,
        timeout: Duration,
    ) -> Result<Value, McpError> {
        let fut = async {
            let mut line = String::new();
            loop {
                line.clear();
                let n = self.stdout.read_line(&mut line).await?;
                if n == 0 {
                    return Err(McpError::Closed);
                }
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let msg: Value = serde_json::from_str(trimmed)?;
                if msg.get("id").and_then(Value::as_u64) == Some(expected_id) {
                    if let Some(err) = msg.get("error") {
                        return Err(McpError::Rpc {
                            code: err.get("code").and_then(Value::as_i64).unwrap_or(-32603),
                            message: err
                                .get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("unknown JSON-RPC error")
                                .to_owned(),
                        });
                    }
                    return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
                }
            }
        };

        tokio::time::timeout(timeout, fut)
            .await
            .map_err(|_| McpError::Timeout {
                id: expected_id,
                timeout,
            })?
    }

    pub async fn request(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, McpError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let frame = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        self.write_frame(&frame).await?;
        self.read_response(id, timeout).await
    }

    pub async fn notify(&mut self, method: &str, params: Option<Value>) -> Result<(), McpError> {
        let mut frame = json!({
            "jsonrpc": "2.0",
            "method": method
        });
        if let Some(p) = params {
            frame["params"] = p;
        }
        self.write_frame(&frame).await
    }

    async fn write_frame(&mut self, frame: &Value) -> Result<(), McpError> {
        let stdin = self.stdin.as_mut().ok_or(McpError::Closed)?;
        let mut encoded = serde_json::to_string(frame)?;
        encoded.push('\n');
        stdin.write_all(encoded.as_bytes()).await?;
        stdin.flush().await?;
        Ok(())
    }

    pub async fn shutdown(&mut self) {
        if let Some(mut stdin) = self.stdin.take() {
            let _ = stdin.shutdown().await;
            drop(stdin);
        }
        if tokio::time::timeout(Duration::from_secs(1), self.child.wait())
            .await
            .is_err()
        {
            let _ = self.child.start_kill();
            let _ = self.child.wait().await;
        }
    }

    pub async fn kill_now(&mut self) {
        drop(self.stdin.take());
        let _ = self.child.start_kill();
        let _ = self.child.wait().await;
    }
}

impl Drop for McpStdioClient {
    fn drop(&mut self) {
        drop(self.stdin.take());
        let _ = self.child.start_kill();
    }
}
