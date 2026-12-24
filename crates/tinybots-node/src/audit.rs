//! Local JSONL audit log (design v7 §5.4, §9.1). Kept for 30 days, never uploaded.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tinybots_protocol::{Origin, ResultStatus};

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

/// One display row after consecutive identical actions are merged.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergedActivity {
    pub timestamp: u64,
    pub bot: String,
    pub tool: String,
    pub result: String,
    pub error: Option<String>,
    pub count: usize,
}

/// Per-tool allowlist for argument fields that are safe to keep in the local
/// audit log. Values that are content rather than metadata are reduced to a
/// length or count; fields not listed here keep only their name.
#[derive(Clone, Copy)]
enum FieldSummary {
    Value,
    Chars,
    Bytes,
    Count,
    Key,
}

fn normalized_key_name(value: &str) -> String {
    value
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|ch| !matches!(ch, '_' | '-' | ' '))
        .collect()
}

fn is_chord_modifier(token: &str) -> bool {
    matches!(
        normalized_key_name(token).as_str(),
        "cmd"
            | "command"
            | "meta"
            | "super"
            | "win"
            | "windows"
            | "ctrl"
            | "control"
            | "ctl"
            | "alt"
            | "option"
            | "opt"
    )
}

fn is_shift(token: &str) -> bool {
    matches!(
        normalized_key_name(token).as_str(),
        "shift" | "lshift" | "rshift"
    )
}

fn is_function_key(name: &str) -> bool {
    let Some(rest) = name.strip_prefix('f') else {
        return false;
    };
    !rest.is_empty()
        && rest.chars().all(|ch| ch.is_ascii_digit())
        && rest
            .parse::<u8>()
            .is_ok_and(|number| (1..=24).contains(&number))
}

fn is_named_nonprinting_key(token: &str) -> bool {
    let name = normalized_key_name(token);
    is_function_key(&name)
        || matches!(
            name.as_str(),
            "return"
                | "enter"
                | "escape"
                | "esc"
                | "tab"
                | "backspace"
                | "delete"
                | "del"
                | "forwarddelete"
                | "insert"
                | "home"
                | "end"
                | "pageup"
                | "pagedown"
                | "up"
                | "down"
                | "left"
                | "right"
                | "arrowup"
                | "arrowdown"
                | "arrowleft"
                | "arrowright"
                | "space"
                | "spacebar"
                | "capslock"
                | "numlock"
                | "scrolllock"
                | "printscreen"
                | "pause"
                | "break"
                | "contextmenu"
                | "menu"
                | "clear"
                | "help"
                | "fn"
        )
}

fn string_tokens(input: &str) -> Vec<&str> {
    input
        .split('+')
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .collect()
}

fn value_tokens(value: &Value) -> Option<Vec<&str>> {
    match value {
        Value::String(text) => Some(string_tokens(text)),
        Value::Array(items) => {
            let mut tokens = Vec::new();
            for item in items {
                let text = item.as_str()?;
                tokens.extend(string_tokens(text));
            }
            Some(tokens)
        }
        _ => None,
    }
}

fn value_has_chord_modifier(value: &Value) -> bool {
    value_tokens(value).is_some_and(|tokens| tokens.into_iter().any(is_chord_modifier))
}

fn key_value_is_safe(value: &Value, modifiers_have_chord: bool) -> bool {
    let Some(tokens) = value_tokens(value) else {
        return false;
    };
    if tokens.is_empty() {
        return false;
    }
    if modifiers_have_chord || tokens.iter().any(|token| is_chord_modifier(token)) {
        return true;
    }
    tokens
        .iter()
        .all(|token| is_shift(token) || is_named_nonprinting_key(token))
        && tokens.iter().any(|token| is_named_nonprinting_key(token))
}

fn screen_safe_field(key: &str) -> Option<FieldSummary> {
    match key {
        "key" | "keys" => Some(FieldSummary::Key),
        // Positions, sizes and target identifiers are metadata, not content.
        "x"
        | "y"
        | "from_x"
        | "from_y"
        | "to_x"
        | "to_y"
        | "x1"
        | "x2"
        | "y1"
        | "y2"
        | "delta_x"
        | "delta_y"
        | "width"
        | "height"
        | "pid"
        | "window_id"
        | "display"
        | "include_screenshot"
        | "max_image_dimension"
        | "sleep_ms"
        | "duration_ms"
        | "direction"
        | "amount"
        | "button"
        | "click_count"
        | "count"
        | "modifiers"
        | "app"
        | "bundle_id"
        | "bundle"
        | "path"
        | "cwd"
        | "session"
        | "session_id"
        | "include" => Some(FieldSummary::Value),
        _ => None,
    }
}

fn is_known_screen_tool(tool: &str) -> bool {
    matches!(
        tool,
        "click"
            | "double_click"
            | "right_click"
            | "drag"
            | "type_text"
            | "browser_type"
            | "press_key"
            | "hotkey"
            | "scroll"
            | "move_cursor"
            | "set_window_frame"
            | "run_script"
            | "run_steps"
            | "get_desktop_state"
            | "get_window_state"
            | "get_browser_state"
            | "get_accessibility_tree"
            | "verify_state"
            | "zoom"
            | "screenshot"
            | "launch_app"
            | "kill_app"
            | "list_apps"
            | "list_windows"
            | "bring_to_front"
            | "invoke_menu"
            | "set_value"
            | "clipboard_read"
            | "clipboard_write"
            | "clipboard_clear"
            | "browser_click"
            | "browser_navigate"
            | "browser_select"
            | "browser_dialog"
            | "browser_set_input_files"
            | "browser_download"
            | "browser_pointer"
            | "browser_prepare"
            | "page"
            | "get_screen_size"
            | "get_cursor_position"
            | "get_agent_cursor_state"
            | "health_report"
            | "check_permissions"
            | "get_config"
            | "get_recording_state"
            | "start_recording"
            | "stop_recording"
            | "get_session"
            | "list_sessions"
            | "start_session"
            | "end_session"
            | "get_guide"
            | "parse_visual_regions"
            | "set_agent_cursor_enabled"
            | "set_agent_cursor_motion"
            | "set_agent_cursor_theme"
            | "set_agent_cursor_badge"
    )
}

fn field_summary(tool: &str, key: &str) -> Option<FieldSummary> {
    match tool {
        "fs_list" | "fs_read" => match key {
            "path" => Some(FieldSummary::Value),
            _ => None,
        },
        "fs_write" => match key {
            "path" => Some(FieldSummary::Value),
            "content" => Some(FieldSummary::Bytes),
            _ => None,
        },
        "run_exec" => match key {
            "cmd" | "cwd" => Some(FieldSummary::Value),
            "args" => Some(FieldSummary::Count),
            _ => None,
        },
        "agent_codex" | "agent_claude" | "agent_antigravity" | "agent_opencode" | "agent_pi" => {
            match key {
                "cwd" => Some(FieldSummary::Value),
                "task" | "prompt" => Some(FieldSummary::Chars),
                _ => None,
            }
        }
        "type_text" | "browser_type" | "clipboard_write" => match key {
            "text" | "content" => Some(FieldSummary::Chars),
            _ => screen_safe_field(key),
        },
        "set_value" => match key {
            "value" => Some(FieldSummary::Chars),
            _ => screen_safe_field(key),
        },
        "run_script" => match key {
            "script" => Some(FieldSummary::Chars),
            _ => screen_safe_field(key),
        },
        other if is_known_screen_tool(other) => screen_safe_field(key),
        _ => None,
    }
}

fn summarize_field(
    out: &mut Map<String, Value>,
    key: &str,
    value: &Value,
    rule: Option<FieldSummary>,
    modifiers_have_chord: bool,
) {
    let omitted = || Value::String("<omitted>".to_string());
    match rule {
        Some(FieldSummary::Value) => {
            let safe = matches!(
                value,
                Value::String(_) | Value::Number(_) | Value::Bool(_) | Value::Null
            );
            out.insert(
                key.to_string(),
                if safe { value.clone() } else { omitted() },
            );
        }
        Some(FieldSummary::Chars) => {
            let summary = value
                .as_str()
                .map(|text| Value::from(text.chars().count() as u64))
                .unwrap_or_else(omitted);
            out.insert(format!("{key}_chars"), summary);
        }
        Some(FieldSummary::Bytes) => {
            let summary = value
                .as_str()
                .map(|text| Value::from(text.len() as u64))
                .unwrap_or_else(omitted);
            out.insert(format!("{key}_bytes"), summary);
        }
        Some(FieldSummary::Count) => {
            let summary = value
                .as_array()
                .map(|items| Value::from(items.len() as u64))
                .unwrap_or_else(omitted);
            out.insert(format!("{key}_count"), summary);
        }
        Some(FieldSummary::Key) => {
            let summary = if key_value_is_safe(value, modifiers_have_chord) {
                value.clone()
            } else {
                omitted()
            };
            out.insert(key.to_string(), summary);
        }
        None => {
            out.insert(key.to_string(), omitted());
        }
    }
}

/// Serializes a content-free summary of tool arguments using a safe allowlist
/// per tool, then truncates to 200 Unicode scalar values (always on a valid
/// UTF-8 boundary). Unknown tools and fields keep only their names.
pub fn argument_summary(tool: &str, arguments: Option<&Map<String, Value>>) -> String {
    let mut out = Map::new();
    if let Some(args) = arguments {
        let modifiers_have_chord = args.get("modifiers").is_some_and(value_has_chord_modifier);
        for (key, value) in args {
            summarize_field(
                &mut out,
                key,
                value,
                field_summary(tool, key),
                modifiers_have_chord,
            );
        }
    }
    let raw = serde_json::to_string(&Value::Object(out)).unwrap_or_else(|_| "{}".to_string());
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

/// A safe key that keeps different files, commands and agent tasks apart while
/// letting repeated screen actions merge. It is never displayed.
fn activity_merge_detail(record: &AuditRecord) -> String {
    if is_known_screen_tool(&record.tool) {
        String::new()
    } else {
        record.argument_summary.clone()
    }
}

/// The UI passes local-midnight boundaries (oldest first), so merging uses the
/// same calendar-day boundary as `localDayKey`, including DST shifts.
fn local_day_index(timestamp: u64, day_starts: &[u64]) -> Option<usize> {
    match day_starts.binary_search(&timestamp) {
        Ok(index) => Some(index),
        Err(0) => None,
        Err(index) => Some(index - 1),
    }
}

type ActivityMergeKey = (
    String,
    String,
    String,
    Option<String>,
    String,
    Option<usize>,
);

/// Collapses consecutive rows with the same bot, visible action, detail,
/// result and local day. Repeated screen work merges; blocked, failed,
/// different native calls and different days stay separate. The newest row
/// supplies the time, equal timestamps keep newest-first order, and the limit
/// is applied only after merging.
pub fn merge_activity(
    records: Vec<AuditRecord>,
    limit: usize,
    day_starts: &[u64],
) -> Vec<MergedActivity> {
    let mut records: Vec<(usize, AuditRecord)> = records.into_iter().enumerate().collect();
    // Later log lines are newer, so equal timestamps sort by descending index.
    records.sort_by(|(left_index, left), (right_index, right)| {
        right
            .timestamp
            .cmp(&left.timestamp)
            .then_with(|| right_index.cmp(left_index))
    });
    let mut merged: Vec<MergedActivity> = Vec::new();
    let mut last_key: Option<ActivityMergeKey> = None;
    for (_, record) in records {
        let action = if is_known_screen_tool(&record.tool) {
            "screen".to_string()
        } else {
            record.tool.clone()
        };
        let detail = activity_merge_detail(&record);
        let key = (
            record.bot.clone(),
            action,
            record.result.clone(),
            record.error.clone(),
            detail,
            local_day_index(record.timestamp, day_starts),
        );
        if last_key.as_ref() == Some(&key)
            && let Some(row) = merged.last_mut()
        {
            row.count += 1;
            continue;
        }
        last_key = Some(key);
        merged.push(MergedActivity {
            timestamp: record.timestamp,
            bot: record.bot,
            tool: record.tool,
            result: record.result,
            error: record.error,
            count: 1,
        });
    }
    merged.truncate(limit);
    merged
}

struct AuditCache {
    len: u64,
    modified: Option<SystemTime>,
    records: Vec<AuditRecord>,
}

pub struct AuditLog {
    path: PathBuf,
    clock: Arc<dyn Clock>,
    retention_ms: u64,
    last_prune_ms: AtomicU64,
    cache: Mutex<Option<AuditCache>>,
    #[cfg(test)]
    content_reads: AtomicU64,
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
            cache: Mutex::new(None),
            #[cfg(test)]
            content_reads: AtomicU64::new(0),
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

    /// Reads and parses the log once per file version. The cache is keyed by
    /// the file length and modified time, so an unchanged log costs two
    /// metadata calls and no full read. Appends, prunes and replaced files
    /// change one of those keys and are read again.
    pub fn read_all(&self) -> io::Result<Vec<AuditRecord>> {
        let before = match fs::metadata(&self.path) {
            Ok(metadata) => metadata,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                if let Ok(mut cache) = self.cache.lock() {
                    *cache = None;
                }
                return Ok(Vec::new());
            }
            Err(err) => return Err(err),
        };
        let before_len = before.len();
        let before_modified = before.modified().ok();
        if let Ok(cache) = self.cache.lock()
            && let Some(cached) = cache.as_ref()
            && cached.len == before_len
            && cached.modified == before_modified
        {
            return Ok(cached.records.clone());
        }

        #[cfg(test)]
        self.content_reads.fetch_add(1, Ordering::SeqCst);
        let content = match fs::read_to_string(&self.path) {
            Ok(content) => content,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                if let Ok(mut cache) = self.cache.lock() {
                    *cache = None;
                }
                return Ok(Vec::new());
            }
            Err(err) => return Err(err),
        };
        let mut records = Vec::new();
        for line in content.lines() {
            if let Ok(record) = serde_json::from_str::<AuditRecord>(line) {
                records.push(record);
            }
        }
        let after = match fs::metadata(&self.path) {
            Ok(metadata) => metadata,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                if let Ok(mut cache) = self.cache.lock() {
                    *cache = None;
                }
                return Ok(records);
            }
            Err(err) => return Err(err),
        };
        let after_len = after.len();
        let after_modified = after.modified().ok();
        // If the file changed while it was read, do not cache a mixed version.
        if before_len == after_len && before_modified == after_modified {
            if let Ok(mut cache) = self.cache.lock() {
                *cache = Some(AuditCache {
                    len: after_len,
                    modified: after_modified,
                    records: records.clone(),
                });
            }
        }
        Ok(records)
    }

    #[cfg(test)]
    fn content_reads(&self) -> u64 {
        self.content_reads.load(Ordering::SeqCst)
    }

    /// Newest-first records for the tray/settings "Recent activity" list.
    /// Equal timestamps keep the later log line first. Damaged lines are
    /// skipped and the result is capped at `limit`.
    pub fn recent(&self, limit: usize) -> io::Result<Vec<AuditRecord>> {
        let mut records: Vec<(usize, AuditRecord)> =
            self.read_all()?.into_iter().enumerate().collect();
        records.sort_by(|(left_index, left), (right_index, right)| {
            right
                .timestamp
                .cmp(&left.timestamp)
                .then_with(|| right_index.cmp(left_index))
        });
        records.truncate(limit);
        Ok(records.into_iter().map(|(_, record)| record).collect())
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
        args.insert("path".to_string(), Value::String(long));
        let summary = argument_summary("fs_read", Some(&args));
        assert_eq!(summary.chars().count(), 200);
        assert!(summary.is_char_boundary(summary.len()));
        assert!(serde_json::to_string(&args).expect("json").chars().count() > 200);
    }

    #[test]
    fn argument_summary_logs_fs_write_path_and_size_not_content() {
        let mut args = Map::new();
        args.insert("path".to_string(), Value::String("~/notes.txt".to_string()));
        let content = "file-body-value";
        args.insert("content".to_string(), Value::String(content.to_string()));
        let summary = argument_summary("fs_write", Some(&args));
        assert!(summary.contains("~/notes.txt"), "{summary}");
        assert!(summary.contains(&content.len().to_string()), "{summary}");
        assert!(!summary.contains(content), "{summary}");
        assert!(summary.contains("content_bytes"), "{summary}");
    }

    #[test]
    fn argument_summary_keeps_only_lengths_for_typed_text_and_agent_prompts() {
        let mut type_args = Map::new();
        type_args.insert("x".to_string(), Value::from(10));
        type_args.insert("y".to_string(), Value::from(20));
        let typed_input = "typed-input-123";
        type_args.insert("text".to_string(), Value::String(typed_input.to_string()));
        let typed = argument_summary("type_text", Some(&type_args));
        assert!(!typed.contains(typed_input), "{typed}");
        assert!(typed.contains("10") && typed.contains("20"), "{typed}");
        assert!(typed.contains("text_chars"), "{typed}");
        assert!(typed.contains(&typed_input.len().to_string()), "{typed}");

        let mut agent_args = Map::new();
        agent_args.insert(
            "cwd".to_string(),
            Value::String("/work/project".to_string()),
        );
        let prompt = "agent-prompt-body";
        agent_args.insert("task".to_string(), Value::String(prompt.to_string()));
        let agent = argument_summary("agent_codex", Some(&agent_args));
        assert!(agent.contains("/work/project"), "{agent}");
        assert!(!agent.contains(prompt), "{agent}");
        assert!(agent.contains("task_chars"), "{agent}");
        assert!(agent.contains(&prompt.len().to_string()), "{agent}");
    }

    #[test]
    fn argument_summary_run_exec_keeps_program_and_count_but_no_arguments_stdin_or_env() {
        let mut args = Map::new();
        args.insert("cmd".to_string(), Value::String("curl".to_string()));
        args.insert("cwd".to_string(), Value::String("/tmp".to_string()));
        args.insert(
            "args".to_string(),
            serde_json::json!(["-H", "Authorization: Bearer arg-value-one"]),
        );
        args.insert(
            "stdin".to_string(),
            Value::String("stdin-value-two".to_string()),
        );
        args.insert(
            "env".to_string(),
            serde_json::json!({"API_KEY": "env-value-three"}),
        );
        let summary = argument_summary("run_exec", Some(&args));
        assert!(summary.contains("curl"), "{summary}");
        assert!(summary.contains("/tmp"), "{summary}");
        assert!(summary.contains("2"), "{summary}");
        assert!(summary.contains("args_count"), "{summary}");
        assert!(!summary.contains("arg-value-one"), "{summary}");
        assert!(!summary.contains("stdin-value-two"), "{summary}");
        assert!(!summary.contains("env-value-three"), "{summary}");
    }

    #[test]
    fn argument_summary_keeps_only_safe_named_keys_and_modifier_chords() {
        let summary = |tool: &str, key: &str, value: Value, modifiers: Option<Value>| {
            let mut args = Map::new();
            args.insert(key.to_string(), value);
            if let Some(modifiers) = modifiers {
                args.insert("modifiers".to_string(), modifiers);
            }
            argument_summary(tool, Some(&args))
        };

        let printable = summary("press_key", "key", Value::String("a".to_string()), None);
        assert!(printable.contains("\"key\":\"<omitted>\""), "{printable}");
        assert!(!printable.contains("\"a\""), "{printable}");

        let shifted_upper = summary(
            "press_key",
            "key",
            Value::String("A".to_string()),
            Some(serde_json::json!(["shift"])),
        );
        assert!(
            shifted_upper.contains("\"key\":\"<omitted>\""),
            "{shifted_upper}"
        );
        assert!(!shifted_upper.contains("\"A\""), "{shifted_upper}");

        let named = summary(
            "press_key",
            "key",
            Value::String("Return".to_string()),
            None,
        );
        assert!(named.contains("\"key\":\"Return\""), "{named}");
        for name in ["Escape", "Tab", "ArrowUp", "F12", "Delete"] {
            let safe = summary("press_key", "key", Value::String(name.to_string()), None);
            assert!(safe.contains(&format!("\"key\":\"{name}\"")), "{safe}");
        }

        let chord = summary("hotkey", "keys", serde_json::json!(["cmd", "s"]), None);
        assert!(chord.contains("\"keys\":[\"cmd\",\"s\"]"), "{chord}");

        let shift_a = summary("hotkey", "keys", serde_json::json!(["shift", "a"]), None);
        assert!(shift_a.contains("\"keys\":\"<omitted>\""), "{shift_a}");
        assert!(!shift_a.contains("\"a\""), "{shift_a}");

        let chord_string = summary("press_key", "key", Value::String("cmd+s".to_string()), None);
        assert!(chord_string.contains("\"key\":\"cmd+s\""), "{chord_string}");

        let modifier_chord = summary(
            "press_key",
            "key",
            Value::String("s".to_string()),
            Some(serde_json::json!(["ctrl"])),
        );
        assert!(modifier_chord.contains("\"key\":\"s\""), "{modifier_chord}");

        let unknown = summary("hotkey", "keys", serde_json::json!(["HyperModifier"]), None);
        assert!(unknown.contains("\"keys\":\"<omitted>\""), "{unknown}");
        assert!(!unknown.contains("HyperModifier"), "{unknown}");
    }

    #[test]
    fn argument_summary_unknown_tools_and_fields_log_only_names() {
        let mut unknown = Map::new();
        unknown.insert(
            "mystery_field".to_string(),
            Value::String("value-one".to_string()),
        );
        unknown.insert(
            "other_field".to_string(),
            Value::String("value-two".to_string()),
        );
        let summary = argument_summary("mystery_tool", Some(&unknown));
        assert!(summary.contains("mystery_field"), "{summary}");
        assert!(summary.contains("other_field"), "{summary}");
        assert!(!summary.contains("value-one"), "{summary}");
        assert!(!summary.contains("value-two"), "{summary}");

        let mut known = Map::new();
        known.insert("path".to_string(), Value::String("~/a.txt".to_string()));
        known.insert(
            "extra_field".to_string(),
            Value::String("do-not-log".to_string()),
        );
        let known_summary = argument_summary("fs_read", Some(&known));
        assert!(known_summary.contains("~/a.txt"), "{known_summary}");
        assert!(known_summary.contains("extra_field"), "{known_summary}");
        assert!(!known_summary.contains("do-not-log"), "{known_summary}");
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

    fn activity_record(
        timestamp: u64,
        bot: &str,
        tool: &str,
        result: &str,
        argument_summary: &str,
        error: Option<&str>,
    ) -> AuditRecord {
        AuditRecord {
            timestamp,
            bot: bot.to_string(),
            origin: Origin::Chat,
            call_id: format!("call_{timestamp}"),
            tool: tool.to_string(),
            argument_summary: argument_summary.to_string(),
            local_decision: "allow".to_string(),
            result: result.to_string(),
            duration_ms: 1,
            error: error.map(str::to_string),
        }
    }

    #[test]
    fn recent_keeps_equal_timestamps_newest_first() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("audit.jsonl");
        let clock = Arc::new(ManualClock::new(1_800_000_000_000));
        let log = AuditLog::new(&path, clock);
        let first = sample_record(1_800_000_000_000, "allow", "ok");
        let second = sample_record(1_800_000_000_000, "allow", "ok");
        log.append(&first).expect("append first");
        log.append(&second).expect("append second");
        let recent = log.recent(10).expect("recent");
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0], second);
        assert_eq!(recent[1], first);
    }

    #[test]
    fn merge_activity_collapses_consecutive_screen_work_and_keeps_details() {
        let records = vec![
            activity_record(50, "Atlas", "click", "ok", "{\"x\":1}", None),
            activity_record(49, "Atlas", "screenshot", "ok", "{}", None),
            activity_record(48, "Atlas", "type_text", "ok", "{\"text_chars\":4}", None),
            activity_record(47, "Atlas", "fs_read", "ok", "{\"path\":\"~/a.txt\"}", None),
            activity_record(46, "Atlas", "fs_read", "ok", "{\"path\":\"~/b.txt\"}", None),
            activity_record(
                45,
                "Atlas",
                "run_exec",
                "rejected_local",
                "{\"cmd\":\"rm\"}",
                Some("blocked"),
            ),
            activity_record(44, "Atlas", "run_exec", "ok", "{\"cmd\":\"rm\"}", None),
        ];
        let merged = merge_activity(records, 200, &[0]);
        assert_eq!(merged.len(), 5);
        assert_eq!(merged[0].tool, "click");
        assert_eq!(merged[0].count, 3);
        assert_eq!(merged[0].timestamp, 50);
        assert_eq!(merged[1].tool, "fs_read");
        assert_eq!(merged[1].count, 1);
        assert_eq!(merged[2].tool, "fs_read");
        assert_eq!(merged[2].count, 1);
        assert_eq!(merged[3].result, "rejected_local");
        assert_eq!(merged[3].count, 1);
        assert_eq!(merged[4].result, "ok");
        assert_eq!(merged[4].count, 1);
    }

    #[test]
    fn merge_activity_does_not_cross_the_supplied_local_day_boundary() {
        // A 23-hour day models a daylight-saving change and is not UTC midnight.
        let day_one = 1_700_000_123_456u64;
        let day_two = day_one + 23 * 60 * 60 * 1000;
        let records = vec![
            activity_record(day_two + 100, "Atlas", "screenshot", "ok", "{}", None),
            activity_record(day_two - 100, "Atlas", "click", "ok", "{}", None),
            activity_record(day_one + 100, "Atlas", "click", "ok", "{}", None),
        ];
        let merged = merge_activity(records, 200, &[day_one, day_two]);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].timestamp, day_two + 100);
        assert_eq!(merged[0].count, 1);
        assert_eq!(merged[1].timestamp, day_two - 100);
        assert_eq!(merged[1].count, 2);
    }

    #[test]
    fn merge_activity_handles_a_25_hour_day() {
        let day_one = 1_700_100_000_000u64;
        let day_two = day_one + 25 * 60 * 60 * 1000;
        let records = vec![
            activity_record(day_two + 100, "Atlas", "screenshot", "ok", "{}", None),
            activity_record(day_two - 100, "Atlas", "screenshot", "ok", "{}", None),
        ];
        let merged = merge_activity(records, 200, &[day_one, day_two]);
        assert_eq!(merged.len(), 2);
        assert!(merged.iter().all(|row| row.count == 1));
    }

    #[test]
    fn merge_activity_keeps_equal_timestamps_newest_first() {
        let records = vec![
            activity_record(
                100,
                "Atlas",
                "fs_read",
                "ok",
                "{\"path\":\"~/a.txt\"}",
                None,
            ),
            activity_record(100, "Atlas", "fs_list", "ok", "{}", None),
        ];
        let merged = merge_activity(records, 200, &[0]);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].tool, "fs_list");
        assert_eq!(merged[1].tool, "fs_read");
    }

    #[test]
    fn merge_activity_keeps_different_files_and_commands_apart() {
        let records = vec![
            activity_record(40, "Atlas", "fs_read", "ok", "{\"path\":\"~/a.txt\"}", None),
            activity_record(39, "Atlas", "fs_read", "ok", "{\"path\":\"~/b.txt\"}", None),
            activity_record(38, "Atlas", "run_exec", "ok", "{\"cmd\":\"ls\"}", None),
            activity_record(37, "Atlas", "run_exec", "ok", "{\"cmd\":\"git\"}", None),
        ];
        let merged = merge_activity(records, 200, &[0]);
        assert_eq!(merged.len(), 4);
        assert!(merged.iter().all(|row| row.count == 1));
    }

    #[test]
    fn merge_activity_resets_on_a_different_row_and_applies_the_limit_afterwards() {
        let records = vec![
            activity_record(9, "Atlas", "click", "ok", "{}", None),
            activity_record(8, "Atlas", "click", "ok", "{}", None),
            activity_record(7, "Nova", "click", "ok", "{}", None),
            activity_record(6, "Nova", "click", "ok", "{}", None),
            activity_record(5, "Nova", "click", "ok", "{}", None),
        ];
        let merged = merge_activity(records, 2, &[0]);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].bot, "Atlas");
        assert_eq!(merged[0].count, 2);
        assert_eq!(merged[1].bot, "Nova");
        assert_eq!(merged[1].count, 3);
    }

    #[test]
    fn unchanged_log_reuses_the_cache_and_changes_are_picked_up() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("audit.jsonl");
        let clock = Arc::new(ManualClock::new(1_800_000_000_000));
        let log = AuditLog::new(&path, clock.clone());

        log.append(&sample_record(clock.now_ms(), "allow", "ok"))
            .expect("append first");
        let first = log.read_all().expect("first read");
        assert_eq!(first.len(), 1);
        let reads = log.content_reads();

        let unchanged = log.read_all().expect("cached read");
        assert_eq!(unchanged, first);
        assert_eq!(
            log.content_reads(),
            reads,
            "an unchanged log was read again"
        );

        log.append(&sample_record(clock.now_ms() + 1, "allow", "ok"))
            .expect("append second");
        let grown = log.read_all().expect("read after append");
        assert_eq!(grown.len(), 2);
        assert!(log.content_reads() > reads, "an appended log stayed cached");

        let old = sample_record(
            clock.now_ms().saturating_sub(AUDIT_RETENTION_MS + 1_000),
            "allow",
            "ok",
        );
        let fresh = sample_record(clock.now_ms() + 2, "allow", "ok");
        std::fs::write(
            &path,
            format!(
                "{}\n{}\n",
                serde_json::to_string(&old).expect("json"),
                serde_json::to_string(&fresh).expect("json")
            ),
        )
        .expect("seed old record");
        log.prune().expect("prune");
        let pruned = log.read_all().expect("read after prune");
        assert_eq!(pruned, vec![fresh], "a pruned log stayed cached");

        let replaced = sample_record(clock.now_ms() + 3, "reject", "rejected_local");
        std::fs::write(
            &path,
            format!("{}\n", serde_json::to_string(&replaced).expect("json")),
        )
        .expect("replace log");
        assert_eq!(
            log.read_all().expect("read after replace"),
            vec![replaced],
            "a replaced log stayed cached"
        );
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
