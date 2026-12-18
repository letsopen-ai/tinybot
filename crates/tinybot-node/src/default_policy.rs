//! Default deny-all `LocalPolicy` used as the safe baseline when no permission
//! engine is injected. The shared contract lives in `policy.rs`.

use std::sync::Arc;

use tokio::sync::watch;

use crate::identity::compute_tools_hash;
use crate::policy::{Decision, LocalPolicy, ToolSnapshot};

/// The default local policy: nothing is open, every tool call is rejected.
#[derive(Debug)]
pub struct DenyAllPolicy {
    version_tx: watch::Sender<u64>,
}

impl DenyAllPolicy {
    pub fn new() -> Self {
        let (version_tx, _rx) = watch::channel(0);
        Self { version_tx }
    }

    /// Bumps the status subscription version, for example after a local settings reload.
    pub fn notify_changed(&self) {
        let next = self.version_tx.borrow().wrapping_add(1);
        let _ = self.version_tx.send(next);
    }
}

impl Default for DenyAllPolicy {
    fn default() -> Self {
        Self::new()
    }
}

impl LocalPolicy for DenyAllPolicy {
    fn evaluate(
        &self,
        _tool_name: &str,
        _arguments: Option<&serde_json::Map<String, serde_json::Value>>,
    ) -> Decision {
        Decision::Reject {
            reason: "No local tools are enabled (default policy denies all)".to_string(),
        }
    }

    fn snapshot(&self) -> ToolSnapshot {
        let tools = Vec::new();
        ToolSnapshot {
            tools_hash: compute_tools_hash(&tools),
            tools,
        }
    }

    fn concurrency(&self) -> usize {
        1
    }

    fn subscribe(&self) -> watch::Receiver<u64> {
        self.version_tx.subscribe()
    }
}

/// Convenience constructor for an `Arc<dyn LocalPolicy>` with the default deny-all policy.
pub fn deny_all_policy() -> Arc<dyn LocalPolicy> {
    Arc::new(DenyAllPolicy::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_policy_denies_everything_and_has_empty_snapshot() {
        let policy = DenyAllPolicy::new();
        assert!(matches!(
            policy.evaluate("click", None),
            Decision::Reject { .. }
        ));
        let snapshot = policy.snapshot();
        assert!(snapshot.tools.is_empty());
        assert!(snapshot.tools_hash.starts_with("sha256:"));
        assert_eq!(policy.concurrency(), 1);
    }

    #[test]
    fn subscription_notifies_on_change() {
        let policy = DenyAllPolicy::new();
        let mut rx = policy.subscribe();
        let initial = *rx.borrow_and_update();
        policy.notify_changed();
        assert!(rx.has_changed().unwrap_or(false));
        let changed = *rx.borrow_and_update();
        assert_ne!(initial, changed);
    }
}
