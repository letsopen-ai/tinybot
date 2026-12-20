//! Shared local-policy contract between the desktop permission engine (#15)
//! and the network/protocol layer (#14).

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Allow,
    Reject { reason: String },
}

/// One immutable view of what is open right now. Tools and hash always belong together.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolSnapshot {
    pub tools: Vec<tinybots_protocol::ToolDescriptor>,
    pub tools_hash: String,
}

/// The only authority on whether a call may run on this computer.
pub trait LocalPolicy: Send + Sync {
    fn evaluate(
        &self,
        tool_name: &str,
        arguments: Option<&serde_json::Map<String, serde_json::Value>>,
    ) -> Decision;
    fn snapshot(&self) -> ToolSnapshot;
    fn concurrency(&self) -> usize;
    /// Value changes whenever a fresh `status` frame is needed.
    fn subscribe(&self) -> tokio::sync::watch::Receiver<u64>;
}
