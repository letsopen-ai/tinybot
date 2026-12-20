//! Async tool execution boundary with cooperative cancellation.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::{Map, Value};
use tinybots_protocol::{
    JsonRpcError, McpJsonRpcResponse, McpToolsCallRequest, Origin, ResultStatus,
};
use tokio::sync::Notify;

/// Cooperative cancellation token passed to executors.
#[derive(Clone, Debug, Default)]
pub struct CancelToken {
    inner: Arc<CancelInner>,
}

#[derive(Debug, Default)]
struct CancelInner {
    cancelled: AtomicBool,
    notify: Notify,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.inner.cancelled.store(true, Ordering::SeqCst);
        self.inner.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.inner.cancelled.load(Ordering::SeqCst)
    }

    /// Resolves once `cancel()` has been called (including if it was cancelled earlier).
    pub async fn cancelled(&self) {
        loop {
            let notified = self.inner.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
            if self.is_cancelled() {
                return;
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct ExecutionRequest {
    pub call_id: String,
    pub bot: String,
    pub origin: Origin,
    pub tool_name: String,
    pub arguments: Option<Map<String, Value>>,
    pub mcp: McpToolsCallRequest,
    pub cancel: CancelToken,
}

pub type ExecutorFuture = Pin<Box<dyn Future<Output = ExecutionOutcome> + Send + 'static>>;

#[derive(Debug, Clone)]
pub struct ExecutionOutcome {
    pub status: ResultStatus,
    pub mcp: Option<McpJsonRpcResponse>,
    pub error: Option<String>,
}

impl ExecutionOutcome {
    pub fn ok(mcp: McpJsonRpcResponse) -> Self {
        Self {
            status: ResultStatus::Ok,
            mcp: Some(mcp),
            error: None,
        }
    }

    pub fn error(status: ResultStatus, message: impl Into<String>) -> Self {
        Self {
            status,
            mcp: None,
            error: Some(message.into()),
        }
    }
}

/// Executes one already-policy-approved call. Implementations must respect
/// `request.cancel` where possible; the node also aborts the future on cancel,
/// deadline, revocation and lost heartbeat.
pub trait ToolExecutor: Send + Sync + 'static {
    fn execute(&self, request: ExecutionRequest) -> ExecutorFuture;
}

/// Default executor: has no tools at all. If it is ever reached, it returns an
/// MCP `-32601 Method not found` style error response.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoToolsExecutor;

impl ToolExecutor for NoToolsExecutor {
    fn execute(&self, request: ExecutionRequest) -> ExecutorFuture {
        let id = request.mcp.id.clone();
        let tool_name = request.tool_name;
        Box::pin(async move {
            let response = McpJsonRpcResponse {
                jsonrpc: "2.0".to_string(),
                id: Some(id),
                result: None,
                error: Some(JsonRpcError {
                    code: -32601,
                    message: format!("Tool '{tool_name}' is not available on this node"),
                    data: None,
                    extra: Default::default(),
                }),
                extra: Default::default(),
            };
            ExecutionOutcome::ok(response)
        })
    }
}
