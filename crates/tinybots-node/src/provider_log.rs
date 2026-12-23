//! Structured, privacy-safe provider error lines for the desktop node.
//!
//! The desktop node does not call cloud model providers directly, but its
//! local Codex and Claude Code agent tools can fail with upstream provider
//! errors. Write those failures as JSON lines to stderr and a private local
//! `provider-errors.jsonl`, after removing credentials and prompt text.

use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::json;

use crate::fsutil::open_private_append;

const MAX_MESSAGE_CHARS: usize = 240;

/// Redact secrets and any known prompt fragment from provider error text.
pub fn sanitize_provider_message(raw: &str, prompt: Option<&str>) -> String {
    let mut text = raw.to_string();
    if let Some(prompt) = prompt {
        let trimmed = prompt.trim();
        if trimmed.chars().count() >= 8 {
            text = text.replace(trimmed, "[prompt omitted]");
        }
    }
    // Remove <soul>...</soul> blocks if an error echoed system prompt material.
    while let Some(start) = text.find("<soul>") {
        if let Some(end) = text[start..].find("</soul>") {
            let end = start + end + "</soul>".len();
            text.replace_range(start..end, "[persona omitted]");
        } else {
            break;
        }
    }
    let mut out = Vec::new();
    let mut redact_next = false;
    for token in text.split_whitespace() {
        if redact_next {
            out.push("[redacted]".to_string());
            redact_next = false;
            continue;
        }
        let lower = token.to_ascii_lowercase();
        let trimmed = token.trim_matches(|ch: char| matches!(ch, '"' | '\'' | ',' | ';'));
        if lower == "bearer" || trimmed.eq_ignore_ascii_case("bearer") {
            out.push(token.to_string());
            redact_next = true;
            continue;
        }
        if trimmed.starts_with("sk-")
            || trimmed.starts_with("eyJ")
            || trimmed.starts_with("ghp_")
            || trimmed.starts_with("gho_")
            || trimmed.starts_with("xox")
        {
            out.push("[redacted]".to_string());
            continue;
        }
        if let Some((key, _value)) = trimmed.split_once('=') {
            let key_lower = key.to_ascii_lowercase();
            if key_lower.contains("api_key")
                || key_lower.contains("apikey")
                || key_lower.contains("token")
                || key_lower.contains("secret")
                || key_lower.contains("password")
                || key_lower.contains("authorization")
            {
                out.push(format!("{key}=[redacted]"));
                continue;
            }
        }
        // Drop long quoted/backticked spans that may echo prompt content.
        if token.len() > 80 && (token.contains('"') || token.contains('\'')) {
            out.push("[text omitted]".to_string());
            continue;
        }
        out.push(token.to_string());
    }
    let mut text = out.join(" ");
    // Drop control characters and keep one line.
    text = text
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() > MAX_MESSAGE_CHARS {
        let mut shortened: String = text.chars().take(MAX_MESSAGE_CHARS - 1).collect();
        shortened.push('…');
        text = shortened;
    }
    text
}

#[allow(clippy::too_many_arguments)]
pub fn log_provider_error(
    log_path: Option<&Path>,
    provider: &str,
    model: Option<&str>,
    status: Option<u16>,
    code: Option<&str>,
    raw_message: &str,
    prompt: Option<&str>,
    request_id: Option<&str>,
) {
    let message = sanitize_provider_message(raw_message, prompt);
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
        "message": message,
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
    fn redacts_secrets_and_prompt_text() {
        let cleaned = sanitize_provider_message(
            "401 Bearer tok_abc123 api_key=abc123 password=hunter2 request failed: 请帮我看看医疗预约",
            Some("请帮我看看医疗预约"),
        );
        assert!(!cleaned.contains("tok_abc123"));
        assert!(!cleaned.contains("abc123"));
        assert!(!cleaned.contains("hunter2"));
        assert!(!cleaned.contains("医疗预约"));
        assert!(cleaned.contains("[prompt omitted]"));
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
            Some("do not log this prompt"),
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
        assert_eq!(line["requestId"], "req_123");
        assert_eq!(line["message"], "Bad Request");
    }
}
