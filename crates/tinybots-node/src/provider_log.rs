//! Structured, privacy-safe provider error lines for the desktop node.
//!
//! The desktop node does not call cloud model providers directly, but its
//! local Codex and Claude Code agent tools can fail with upstream provider
//! errors. Write only allowlisted fields (provider, model, HTTP status, strict
//! error code, fixed reason category and strict request id) as JSON lines to
//! stderr and a private local `provider-errors.jsonl`. Upstream message text is
//! inspected only to pick a fixed category and is never written.

use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::json;

use crate::fsutil::open_private_append;

fn safe_code(value: Option<&str>) -> Option<String> {
    let normalized = value?.trim().to_ascii_lowercase();
    if !(1..=64).contains(&normalized.len()) {
        return None;
    }
    normalized
        .chars()
        .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || matches!(ch, '_' | '.' | '-'))
        .then_some(normalized)
}

fn safe_request_id(value: Option<&str>) -> Option<String> {
    let trimmed = value?.trim();
    if !(1..=128).contains(&trimmed.len()) {
        return None;
    }
    trimmed
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | ':' | '-'))
        .then(|| trimmed.to_string())
}

fn safe_identifier(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if !(1..=160).contains(&trimmed.len()) {
        return None;
    }
    trimmed
        .chars()
        .all(|ch| {
            ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | ':' | '/' | '@' | '+' | '-')
        })
        .then(|| trimmed.to_string())
}

/// Fixed safe reason category; never returns upstream text.
pub fn classify_provider_reason(
    raw: &str,
    status: Option<u16>,
    code: Option<&str>,
) -> &'static str {
    let text = format!("{} {}", raw, code.unwrap_or("")).to_ascii_lowercase();
    if text.contains("chatgpt connection expired") || text.contains("reconnect chatgpt") {
        return "refresh_expired";
    }
    if text.contains("could not refresh chatgpt") || text.contains("refresh chatgpt sign-in") {
        return "refresh_failed";
    }
    if status == Some(401)
        || status == Some(403)
        || text.contains("unauthor")
        || text.contains("invalid api key")
        || text.contains("invalid key")
        || text.contains("api_key")
        || text.contains("api-key")
        || text.contains("apikey")
        || text.contains("key rejected")
        || text.contains("forbidden")
    {
        return "auth";
    }
    if text.contains("usage limit")
        || text.contains("usage_limit")
        || text.contains("quota")
        || text.contains("billing")
    {
        return "usage_limit";
    }
    if status == Some(404)
        || text.contains("model_not_found")
        || text.contains("unknown model")
        || text.contains("no such model")
    {
        return "model_not_found";
    }
    if status == Some(429) || text.contains("rate limit") || text.contains("rate_limit") {
        return "rate_limit";
    }
    if status == Some(400) || status == Some(422) {
        return "request_rejected";
    }
    if status.is_some_and(|value| value >= 500) {
        return "provider_error";
    }
    if text.contains("timeout") || text.contains("timed out") {
        return "timeout";
    }
    if text.contains("network")
        || text.contains("fetch failed")
        || text.contains("connection error")
        || text.contains("connection refused")
        || text.contains("connection reset")
    {
        return "network";
    }
    if text.contains("stream ended") || text.contains("stream disconnected") {
        return "stream_incomplete";
    }
    if text.contains("empty response") || text.contains("no output") {
        return "empty_reply";
    }
    "unknown"
}

#[allow(clippy::too_many_arguments)]
pub fn log_provider_error(
    log_path: Option<&Path>,
    provider: &str,
    model: Option<&str>,
    status: Option<u16>,
    code: Option<&str>,
    raw_message: &str,
    request_id: Option<&str>,
) {
    let provider = safe_identifier(provider).unwrap_or_else(|| "unknown".to_string());
    let model = model.and_then(safe_identifier);
    let status = status.filter(|value| (100..=599).contains(value));
    let code = safe_code(code);
    let reason = classify_provider_reason(raw_message, status, code.as_deref());
    let request_id = safe_request_id(request_id);
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let line = json!({
        "event": "provider_error",
        "timestamp": timestamp,
        "provider": provider,
        "model": model,
        "status": status,
        "code": code,
        "reason": reason,
        "requestId": request_id,
    })
    .to_string();
    eprintln!("{line}");
    if let Some(path) = log_path {
        if let Ok(mut file) = open_private_append(path) {
            let _ = writeln!(file, "{line}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn classifies_sensitive_inputs_without_echoing_them() {
        let secrets = [
            "auth-token-value",
            "digest-response-value",
            "shortkey",
            "customkey",
            "spacedtoken",
            "accesstokenvalue",
            "example-query",
        ];
        let raw = format!(
            "401 Authorization: Token {} Authorization: Digest username=alice, response={} Invalid API key provided: {} Invalid key: {} token {} access_token {} https://user:pass@example.test?token={}",
            secrets[0], secrets[1], secrets[2], secrets[3], secrets[4], secrets[5], secrets[6]
        );
        let reason = classify_provider_reason(&raw, Some(401), None);
        assert_eq!(reason, "auth");
        for secret in secrets {
            assert!(!reason.contains(secret));
        }
    }

    #[test]
    fn filters_code_and_request_id_to_strict_patterns() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("provider-errors.jsonl");
        log_provider_error(
            Some(&path),
            "codex-cli",
            Some("gpt-6.2-sol"),
            Some(400),
            Some("Bad Code / with spaces"),
            "secret prompt text and Authorization: Token auth-token-value",
            Some("bad request id with spaces"),
        );
        let content = fs::read_to_string(&path).expect("read provider log");
        let line: serde_json::Value =
            serde_json::from_str(content.lines().next().expect("line")).expect("json");
        assert_eq!(line["code"], serde_json::Value::Null);
        assert_eq!(line["requestId"], serde_json::Value::Null);
        assert_eq!(line["status"], 400);
        assert_eq!(line["reason"], "request_rejected");
        assert!(line.get("message").is_none());
        assert!(!content.contains("auth-token-value"));
        assert!(!content.contains("secret prompt text"));
    }

    #[test]
    fn appends_structured_provider_error_jsonl() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("provider-errors.jsonl");
        log_provider_error(
            Some(&path),
            "codex-cli",
            Some("gpt-6.2-sol"),
            Some(400),
            Some("invalid_request"),
            "Bad Request",
            Some("req_123"),
        );
        let content = fs::read_to_string(&path).expect("read provider log");
        let line: serde_json::Value =
            serde_json::from_str(content.lines().next().expect("line")).expect("json");
        assert_eq!(line["event"], "provider_error");
        assert_eq!(line["provider"], "codex-cli");
        assert_eq!(line["model"], "gpt-6.2-sol");
        assert_eq!(line["status"], 400);
        assert_eq!(line["code"], "invalid_request");
        assert_eq!(line["reason"], "request_rejected");
        assert_eq!(line["requestId"], "req_123");
        assert!(line.get("message").is_none());
    }
}
