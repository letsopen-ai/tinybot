//! Local JSONL audit log (design v7 §5.4, §9.1). Kept for 30 days, never uploaded.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tinybot_protocol::{Origin, ResultStatus};

use crate::clock::Clock;
use crate::fsutil::{open_private_append, write_private_file};

pub const AUDIT_RETENTION_MS: u64 = 30 * 24 * 60 * 60 * 1000;
pub const MAX_ARGUMENT_SUMMARY_CHARS: usize = 200;
const PRUNE_INTERVAL_MS: u64 = 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditRecord {
    /// Milliseconds since the Unix epoch.
    pub timestamp: u64,
    pub bot: String,
    pub origin: Origin,
    pub call_id: String,
    pub tool: String,
    pub argument_summary: String,
    pub local_decision: String,
    pub result: String,
    pub duration_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Serializes tool arguments and truncates to 200 Unicode scalar values
/// (always on a valid UTF-8 boundary).
pub fn argument_summary(arguments: Option<&Map<String, Value>>) -> String {
    let raw = match arguments {
        Some(args) => serde_json::to_string(args).unwrap_or_else(|_| "{}".to_string()),
        None => "{}".to_string(),
    };
    truncate_chars(&raw, MAX_ARGUMENT_SUMMARY_CHARS)
}

pub fn truncate_chars(input: &str, max_chars: usize) -> String {
    if input.chars().count() <= max_chars {
        input.to_string()
    } else {
        input.chars().take(max_chars).collect()
    }
}

pub fn status_label(status: ResultStatus) -> &'static str {
    match status {
        ResultStatus::Ok => "ok",
        ResultStatus::RejectedLocal => "rejected_local",
        ResultStatus::Paused => "paused",
        ResultStatus::Busy => "busy",
        ResultStatus::TooLarge => "too_large",
        ResultStatus::Cancelled => "cancelled",
        ResultStatus::Timeout => "timeout",
    }
}

pub struct AuditLog {
    path: PathBuf,
    clock: Arc<dyn Clock>,
    retention_ms: u64,
    last_prune_ms: AtomicU64,
}

impl std::fmt::Debug for AuditLog {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuditLog")
            .field("path", &self.path)
            .field("retention_ms", &self.retention_ms)
            .finish_non_exhaustive()
    }
}

impl AuditLog {
    pub fn new(path: impl Into<PathBuf>, clock: Arc<dyn Clock>) -> Self {
        Self::with_retention(path, clock, AUDIT_RETENTION_MS)
    }

    pub fn with_retention(
        path: impl Into<PathBuf>,
        clock: Arc<dyn Clock>,
        retention_ms: u64,
    ) -> Self {
        Self {
            path: path.into(),
            clock,
            retention_ms,
            last_prune_ms: AtomicU64::new(0),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn now_ms(&self) -> u64 {
        self.clock.now_ms()
    }

    /// Appends one JSON line. Creates the file with mode 0600 on Unix.
    pub fn append(&self, record: &AuditRecord) -> io::Result<()> {
        let now = self.clock.now_ms();
        let last = self.last_prune_ms.load(Ordering::SeqCst);
        if last == 0 || now.saturating_sub(last) >= PRUNE_INTERVAL_MS {
            let _ = self.prune();
            self.last_prune_ms.store(now, Ordering::SeqCst);
        }
        let mut file = open_private_append(&self.path)?;
        let line = serde_json::to_string(record)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
        file.write_all(line.as_bytes())?;
        file.write_all(b"\n")?;
        file.flush()?;
        Ok(())
    }

    /// Deletes lines older than the retention window (default 30 days).
    /// Rewrites atomically while preserving 0600 permissions on Unix.
    pub fn prune(&self) -> io::Result<()> {
        let content = match fs::read_to_string(&self.path) {
            Ok(content) => content,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(err),
        };
        let now = self.clock.now_ms();
        let cutoff = now.saturating_sub(self.retention_ms);
        let mut kept = String::new();
        for line in content.lines() {
            let Ok(record) = serde_json::from_str::<AuditRecord>(line) else {
                continue;
            };
            if record.timestamp >= cutoff {
                kept.push_str(line);
                kept.push('\n');
            }
        }
        if kept.len() == content.len() {
            return Ok(());
        }
        write_private_file(&self.path, kept.as_bytes())
    }

    pub fn read_all(&self) -> io::Result<Vec<AuditRecord>> {
        let content = match fs::read_to_string(&self.path) {
            Ok(content) => content,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(err) => return Err(err),
        };
        let mut records = Vec::new();
        for line in content.lines() {
            if let Ok(record) = serde_json::from_str::<AuditRecord>(line) {
                records.push(record);
            }
        }
        Ok(records)
    }

    /// Newest-first records for the tray/settings "Recent activity" list.
    /// Damaged lines are skipped and the result is capped at `limit`.
    pub fn recent(&self, limit: usize) -> io::Result<Vec<AuditRecord>> {
        let mut records = self.read_all()?;
        records.sort_by_key(|left| std::cmp::Reverse(left.timestamp));
        records.truncate(limit);
        Ok(records)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::ManualClock;

    fn sample_record(ts: u64, decision: &str, result: &str) -> AuditRecord {
        AuditRecord {
            timestamp: ts,
            bot: "bot_main".to_string(),
            origin: Origin::Chat,
            call_id: "run_1:tc_1".to_string(),
            tool: "click".to_string(),
            argument_summary: "{\"x\":1}".to_string(),
            local_decision: decision.to_string(),
            result: result.to_string(),
            duration_ms: 12,
            error: None,
        }
    }

    #[test]
    fn argument_summary_truncates_on_utf8_boundary_to_200_chars() {
        let mut args = Map::new();
        let long = "汉🙂".repeat(150);
        args.insert("text".to_string(), Value::String(long));
        let summary = argument_summary(Some(&args));
        assert_eq!(summary.chars().count(), 200);
        assert!(summary.is_char_boundary(summary.len()));
        assert!(serde_json::to_string(&args).expect("json").chars().count() > 200);
    }

    #[test]
    fn append_prunes_old_entries_and_sets_0600() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("config").join("audit.jsonl");
        let clock = Arc::new(ManualClock::new(1_800_000_000_000));
        let log = AuditLog::new(&path, clock.clone());

        let old = sample_record(
            1_800_000_000_000 - AUDIT_RETENTION_MS - 1_000,
            "allow",
            "ok",
        );
        let fresh = sample_record(clock.now_ms(), "reject", "rejected_local");
        // Write both directly first, then append triggers pruning.
        std::fs::create_dir_all(path.parent().expect("parent")).expect("dir");
        std::fs::write(
            &path,
            format!(
                "{}\n{}\n",
                serde_json::to_string(&old).expect("json"),
                serde_json::to_string(&fresh).expect("json")
            ),
        )
        .expect("seed");

        log.append(&sample_record(clock.now_ms(), "allow", "ok"))
            .expect("append");
        let records = log.read_all().expect("read");
        assert_eq!(records.len(), 2);
        assert!(
            records
                .iter()
                .all(|r| r.timestamp >= clock.now_ms() - AUDIT_RETENTION_MS)
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path)
                .expect("metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn logging_rejected_calls_keeps_all_fields() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("audit.jsonl");
        let clock = Arc::new(ManualClock::new(12345));
        let log = AuditLog::new(&path, clock);
        let record = sample_record(12345, "reject", "rejected_local");
        log.append(&record).expect("append");
        let records = log.read_all().expect("read");
        assert_eq!(records, vec![record]);
    }
}
