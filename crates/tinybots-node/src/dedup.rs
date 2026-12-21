//! Bounded `call_id` result cache and content fingerprinting.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use tinybots_protocol::{Frame, McpToolsCallRequest, Origin};

/// Long enough to outlive the longest node job deadline (31 minutes for
/// Codex/Claude) plus the Hub's grace window, so a restart can still recover
/// a cached result instead of losing it.
pub const DEFAULT_CALL_ID_TTL: Duration = Duration::from_secs(45 * 60);
pub const DEFAULT_DEDUP_MAX_ENTRIES: usize = 1024;
pub const DEFAULT_DEDUP_MAX_BYTES: usize = 64 * 1024 * 1024;

/// Canonical fingerprint of a call's content (everything except the connection).
/// The same `call_id` with a different fingerprint is rejected.
pub fn call_fingerprint(
    bot: &str,
    origin: Origin,
    deadline_ms: Option<u64>,
    mcp: &McpToolsCallRequest,
) -> String {
    let payload = serde_json::json!({
        "bot": bot,
        "origin": origin,
        "deadline_ms": deadline_ms,
        "mcp": mcp,
    });
    let bytes = serde_json::to_vec(&payload).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

#[derive(Debug, Clone, PartialEq)]
pub enum CacheLookup {
    Miss,
    Cached(Box<Frame>),
    /// Entry existed for the same id but the full result frame was evicted to
    /// stay within the memory budget. Never re-executes.
    Tombstone,
    Conflict,
}

#[derive(Debug)]
struct CacheEntry {
    fingerprint: String,
    result: Option<Frame>,
    recorded_at: Instant,
    bytes: usize,
}

#[derive(Debug)]
pub struct ResultCache {
    ttl: Duration,
    max_entries: usize,
    max_bytes: usize,
    entries: HashMap<String, CacheEntry>,
    cached_bytes: usize,
}

impl ResultCache {
    pub fn new(ttl: Duration, max_entries: usize, max_bytes: usize) -> Self {
        Self {
            ttl,
            max_entries,
            max_bytes,
            entries: HashMap::new(),
            cached_bytes: 0,
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn max_entries(&self) -> usize {
        self.max_entries
    }

    pub fn cached_bytes(&self) -> usize {
        self.cached_bytes
    }

    /// Removes entries older than the TTL. Returns the number removed.
    pub fn prune(&mut self, now: Instant) -> usize {
        let ttl = self.ttl;
        let mut removed = 0usize;
        self.entries.retain(|_, entry| {
            let keep = now.saturating_duration_since(entry.recorded_at) < ttl;
            if !keep {
                removed += 1;
                self.cached_bytes = self.cached_bytes.saturating_sub(entry.bytes);
            }
            keep
        });
        removed
    }

    pub fn lookup(&mut self, call_id: &str, fingerprint: &str, now: Instant) -> CacheLookup {
        self.prune(now);
        let Some(entry) = self.entries.get(call_id) else {
            return CacheLookup::Miss;
        };
        if entry.fingerprint != fingerprint {
            return CacheLookup::Conflict;
        }
        match &entry.result {
            Some(frame) => CacheLookup::Cached(Box::new(frame.clone())),
            None => CacheLookup::Tombstone,
        }
    }

    /// Inserts a terminal result for `call_id`. A slot for every in-flight call
    /// is reserved by the node before execution (`len + in_flight < max_entries`),
    /// so this always records either the result or a tombstone keyed by the same
    /// id. If the byte budget would be exceeded, only a tombstone is stored: the
    /// id is still known and a duplicate is rejected rather than re-executed.
    pub fn store(
        &mut self,
        call_id: String,
        fingerprint: String,
        frame: Frame,
        serialized_bytes: usize,
        now: Instant,
    ) {
        self.prune(now);
        if let Some(existing) = self.entries.get(&call_id) {
            // Never overwrite a different-content entry; same content terminal
            // results are first-writer-wins.
            if existing.fingerprint == fingerprint {
                return;
            }
        }
        let can_keep_frame = serialized_bytes <= self.max_bytes
            && self.cached_bytes.saturating_add(serialized_bytes) <= self.max_bytes;
        let entry = if can_keep_frame {
            self.cached_bytes += serialized_bytes;
            CacheEntry {
                fingerprint,
                result: Some(frame),
                recorded_at: now,
                bytes: serialized_bytes,
            }
        } else {
            CacheEntry {
                fingerprint,
                result: None,
                recorded_at: now,
                bytes: 0,
            }
        };
        self.entries.insert(call_id, entry);
    }

    /// Stores only a tombstone (used when an in-flight call is aborted so it can
    /// never be re-executed if the Hub replays the same id after reconnect).
    pub fn store_tombstone(&mut self, call_id: String, fingerprint: String, now: Instant) {
        self.prune(now);
        if self
            .entries
            .get(&call_id)
            .is_some_and(|existing| existing.fingerprint == fingerprint)
        {
            return;
        }
        self.entries.insert(
            call_id,
            CacheEntry {
                fingerprint,
                result: None,
                recorded_at: now,
                bytes: 0,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tinybots_protocol::{JsonRpcId, McpToolsCallParams, ResultStatus};

    fn sample_mcp(name: &str) -> McpToolsCallRequest {
        McpToolsCallRequest {
            jsonrpc: "2.0".to_string(),
            id: JsonRpcId::String("call-1".to_string()),
            method: "tools/call".to_string(),
            params: McpToolsCallParams {
                name: name.to_string(),
                arguments: None,
                extra: Default::default(),
            },
            extra: Default::default(),
        }
    }

    fn sample_result(id: &str) -> Frame {
        Frame::Result {
            m: "m_self".to_string(),
            id: id.to_string(),
            status: ResultStatus::Ok,
            ms: 1,
            mcp: None,
            error: None,
        }
    }

    #[test]
    fn fingerprint_changes_with_content() {
        let a = call_fingerprint("bot", Origin::Chat, None, &sample_mcp("click"));
        let b = call_fingerprint("bot", Origin::Chat, None, &sample_mcp("type"));
        assert_ne!(a, b);
    }

    #[test]
    fn caches_same_id_and_rejects_conflicting_content() {
        let mut cache = ResultCache::new(DEFAULT_CALL_ID_TTL, 8, 1024 * 1024);
        let now = Instant::now();
        let fp = call_fingerprint("bot", Origin::Chat, None, &sample_mcp("click"));
        assert_eq!(cache.lookup("run:1", &fp, now), CacheLookup::Miss);
        cache.store(
            "run:1".to_string(),
            fp.clone(),
            sample_result("run:1"),
            64,
            now,
        );
        assert!(matches!(
            cache.lookup("run:1", &fp, now),
            CacheLookup::Cached(_)
        ));
        assert_eq!(
            cache.lookup("run:1", "different-fingerprint", now),
            CacheLookup::Conflict
        );
    }

    #[test]
    fn dedup_cache_outlives_the_longest_job_deadline() {
        assert!(DEFAULT_CALL_ID_TTL > Duration::from_secs(31 * 60 + 10));
    }

    #[test]
    fn expires_after_the_configured_ttl() {
        let mut cache = ResultCache::new(DEFAULT_CALL_ID_TTL, 8, 1024 * 1024);
        let now = Instant::now();
        let fp = "fp".to_string();
        cache.store(
            "run:1".to_string(),
            fp.clone(),
            sample_result("run:1"),
            64,
            now,
        );
        let just_before = now + Duration::from_secs(45 * 60 - 1);
        assert!(matches!(
            cache.lookup("run:1", &fp, just_before),
            CacheLookup::Cached(_)
        ));
        let after = now + Duration::from_secs(45 * 60 + 1);
        assert_eq!(cache.lookup("run:1", &fp, after), CacheLookup::Miss);
        assert!(cache.is_empty());
    }

    #[test]
    fn bounds_memory_without_allowing_reexecution() {
        let mut cache = ResultCache::new(DEFAULT_CALL_ID_TTL, 2, 100);
        let now = Instant::now();
        let fp = "fp".to_string();
        cache.store(
            "run:1".to_string(),
            fp.clone(),
            sample_result("run:1"),
            80,
            now,
        );
        cache.store(
            "run:2".to_string(),
            fp.clone(),
            sample_result("run:2"),
            80,
            now,
        );
        // Byte budget exceeded -> tombstone, not a miss.
        assert_eq!(cache.lookup("run:2", &fp, now), CacheLookup::Tombstone);
        assert_eq!(cache.cached_bytes(), 80);
        assert_eq!(cache.len(), 2);
    }
}
