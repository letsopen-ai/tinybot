//! Structured, privacy-safe provider error lines for the desktop node.
//!
//! The desktop node does not call cloud model providers directly, but its
//! local Codex and Claude Code agent tools can fail with upstream provider
//! errors. Write those failures as JSON lines to stderr and a private local
//! `provider-errors.jsonl`, keeping only allowlisted fields and a strongly
//! redacted, capped message.

use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::json;

use crate::fsutil::open_private_append;

const MAX_MESSAGE_CHARS: usize = 240;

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

fn is_sensitive_word(lower: &str) -> bool {
    lower.contains("authorization")
        || lower.contains("proxy-authorization")
        || lower.contains("api_key")
        || lower.contains("api-key")
        || lower.contains("apikey")
        || lower.contains("access_token")
        || lower.contains("refresh_token")
        || lower.contains("id_token")
        || lower.contains("token")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("credential")
        || lower.contains("signature")
        || lower.contains("set-cookie")
}

fn strip_prompt_echo(mut text: String, prompt: Option<&str>) -> String {
    if let Some(prompt) = prompt {
        let trimmed = prompt.trim();
        if !trimmed.is_empty() {
            if text.contains(trimmed) {
                text = text.replace(trimmed, "[prompt omitted]");
            }
            if trimmed.chars().count() >= 8 {
                // Catch partial echoes anywhere in the message, including
                // tails of long prompts, by walking the message in 8-char
                // windows and checking them against the prompt.
                let chars: Vec<char> = text.chars().collect();
                let mut out = String::new();
                let mut index = 0;
                while index < chars.len() {
                    if index + 8 <= chars.len() {
                        let window: String = chars[index..index + 8].iter().collect();
                        if !window.starts_with("[prompt") && trimmed.contains(&window) {
                            out.push_str("[prompt omitted]");
                            index += 8;
                            continue;
                        }
                    }
                    out.push(chars[index]);
                    index += 1;
                }
                text = out;
            }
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
    text
}

fn redact_tokens(text: &str) -> String {
    let mut out = Vec::new();
    let mut redact_next = false;
    let mut sensitive_window = 0usize;
    let mut previous = String::new();
    for token in text.split_whitespace() {
        if redact_next {
            let lower = token
                .trim_matches(|ch: char| matches!(ch, '"' | '\'' | ',' | ';' | ':'))
                .to_ascii_lowercase();
            if lower == "basic" || lower == "bearer" {
                out.push("[redacted-auth]".to_string());
                redact_next = true;
                continue;
            }
            out.push("[redacted]".to_string());
            redact_next = false;
            continue;
        }
        let trimmed = token.trim_matches(|ch: char| matches!(ch, '"' | '\'' | ',' | ';'));
        let lower = trimmed.to_ascii_lowercase();
        if trimmed.to_ascii_lowercase().starts_with("http://")
            || trimmed.to_ascii_lowercase().starts_with("https://")
        {
            let lower_url = trimmed.to_ascii_lowercase();
            if trimmed.contains('@')
                || lower_url.contains("token=")
                || lower_url.contains("key=")
                || lower_url.contains("secret=")
                || lower_url.contains("signature=")
                || lower_url.contains("api_key=")
                || lower_url.contains("apikey=")
                || lower_url.contains("access_token=")
            {
                out.push("[redacted-url]".to_string());
                continue;
            }
        }
        let bare = lower.trim_end_matches(':');
        let previous_bare = previous.trim_end_matches(':');
        if (previous_bare == "api" && bare.starts_with("key")) || bare == "api key" {
            sensitive_window = 5;
        }
        previous = lower.clone();
        if bare == "bearer" || bare == "basic" {
            out.push("[redacted-auth]".to_string());
            redact_next = true;
            continue;
        }
        if is_sensitive_word(&lower) {
            sensitive_window = 4;
            if let Some((key, _value)) = trimmed.split_once('=') {
                if is_sensitive_word(&key.to_ascii_lowercase()) {
                    out.push(format!("{key}=[redacted]"));
                    continue;
                }
            }
            if let Some((key, _value)) = trimmed.split_once(':') {
                if is_sensitive_word(&key.to_ascii_lowercase()) {
                    out.push(format!("{key}=[redacted]"));
                    continue;
                }
            }
            if token.ends_with(':') || token.ends_with(": ") {
                out.push(format!("{bare}=[redacted]"));
                redact_next = true;
                continue;
            }
        }
        if sensitive_window > 0 {
            sensitive_window -= 1;
            if (bare == "provided" || bare == "is") && (token.ends_with(':') || token == bare) {
                out.push(token.to_string());
                redact_next = true;
                continue;
            }
            if bare.starts_with("key") && token.ends_with(':') {
                out.push(token.to_string());
                redact_next = true;
                continue;
            }
        }
        let prefix_lower = trimmed.to_ascii_lowercase();
        if prefix_lower.starts_with("sk-")
            || prefix_lower.starts_with("eyj")
            || prefix_lower.starts_with("ghp_")
            || prefix_lower.starts_with("gho_")
            || prefix_lower.starts_with("ghs_")
            || prefix_lower.starts_with("github_pat_")
            || prefix_lower.starts_with("xox")
            || prefix_lower.starts_with("aiza")
        {
            out.push("[redacted-token]".to_string());
            continue;
        }
        if trimmed.len() >= 24
            && trimmed
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '+'))
        {
            out.push("[redacted-token]".to_string());
            continue;
        }
        if trimmed.len() >= 20
            && trimmed.chars().any(|ch| ch.is_ascii_digit())
            && trimmed.chars().any(|ch| ch.is_ascii_alphabetic())
            && trimmed
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.'))
        {
            out.push("[redacted-token]".to_string());
            continue;
        }
        if trimmed.chars().count() >= 24 && (token.contains('"') || token.contains('\'')) {
            out.push("[text omitted]".to_string());
            continue;
        }
        out.push(token.to_string());
    }
    out.join(" ")
}

/// Redact credentials and any known prompt fragment from provider error text.
pub fn sanitize_provider_message(raw: &str, prompt: Option<&str>) -> String {
    let limited: String = raw.chars().take(8000).collect();
    let without_prompt = strip_prompt_echo(limited, prompt);
    let mut text = redact_tokens(&without_prompt);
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
    let provider = safe_identifier(provider).unwrap_or_else(|| "unknown".to_string());
    let model = model.and_then(safe_identifier);
    let status = status.filter(|value| (100..=599).contains(value));
    let code = safe_code(code);
    let request_id = safe_request_id(request_id);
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
    fn redacts_auth_basic_short_keys_urls_and_prompt_echoes() {
        let prompt = "short";
        let basic = ["example", "-auth-value"].concat();
        let provided = ["example", "-key-value"].concat();
        let url_pass = ["example", "-pass"].concat();
        let query_secret = ["example", "-query"].concat();
        let url_key = ["example", "-urlkey"].concat();
        let raw = format!(
            "401 Authorization: Basic {basic} Invalid API key provided: {provided} api_key={provided} password={url_pass} https://user:{url_pass}@example.test/path?token={query_secret} /v1/chat?api_key={url_key} short"
        );
        let cleaned = sanitize_provider_message(&raw, Some(prompt));
        for leaked in [
            basic.as_str(),
            provided.as_str(),
            url_pass.as_str(),
            query_secret.as_str(),
            url_key.as_str(),
            "short",
        ] {
            assert!(!cleaned.contains(leaked), "leaked {leaked}: {cleaned}");
        }
    }

    #[test]
    fn redacts_long_prompt_tails_and_standalone_keys() {
        let prompt = format!("{}TAIL_SHOULD_NOT_LEAK_12345", "A".repeat(170));
        let cleaned = sanitize_provider_message(
            "provider said TAIL_SHOULD_NOT_LEAK_12345 and key A1b2C3d4E5f6G7h8I9j0K1l2M3n4",
            Some(&prompt),
        );
        assert!(!cleaned.contains("TAIL_SHOULD_NOT_LEAK_12345"));
        assert!(!cleaned.contains("A1b2C3d4E5f6G7h8I9j0K1l2M3n4"));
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
            "Bad Request",
            Some("do not log this prompt"),
            Some("bad request id with spaces"),
        );
        let content = fs::read_to_string(&path).expect("read provider log");
        let line: serde_json::Value =
            serde_json::from_str(content.lines().next().expect("line")).expect("json");
        assert_eq!(line["code"], serde_json::Value::Null);
        assert_eq!(line["requestId"], serde_json::Value::Null);
        assert_eq!(line["status"], 400);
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
