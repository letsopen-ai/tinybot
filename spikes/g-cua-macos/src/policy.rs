//! Tool inventory analysis, `readOnlyHint` classification, tool filtering, and
//! pre-call `apps_allow` / `apps_deny` parameter inspection for tinyBot v7 §6.3, §7.3.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Tools filtered out by tinyBot's cua layer (never exposed to the cloud Hub):
/// - `check_for_update`: triggers outbound network release lookup (v7 §7.5)
/// - `install_ffmpeg` / `install_extension`: downloads/installs software outside tinyBot updates (v7 §7.5)
pub const FILTERED_OUT_TOOLS: &[&str] = &[
    "check_for_update",
    "install_ffmpeg",
    "install_extension",
];

/// Input-schema property names that can identify a target application or window.
pub const TARGET_APP_PARAM_NAMES: &[&str] = &[
    "app",
    "app_name",
    "application",
    "bundle_id",
    "bundle_identifier",
    "pid",
    "process_id",
    "window_id",
    "target_app",
    "process_name",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolInspectionEntry {
    pub name: String,
    pub read_only_hint: Option<bool>,
    pub destructive_hint: Option<bool>,
    pub idempotent_hint: Option<bool>,
    pub open_world_hint: Option<bool>,
    pub target_params: Vec<String>,
    pub raw_json_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolInventoryAnalysis {
    pub total_tools: usize,
    pub filtered_tools_count: usize,
    pub filtered_out_names: Vec<String>,
    pub raw_json_bytes: usize,
    pub estimated_tokens_chars_div_4: usize,
    pub estimated_tokens_json_heuristic: usize,
    pub readonly_true_count: usize,
    pub readonly_false_count: usize,
    pub readonly_missing_count: usize,
    pub tools_with_target_params_count: usize,
    pub tools_without_target_params_count: usize,
    pub overlay_tools: Vec<String>,
    pub entries: Vec<ToolInspectionEntry>,
}

/// Analyze the raw MCP `tools/list` result payload.
pub fn analyze_tools_list(tools_list_result: &Value) -> ToolInventoryAnalysis {
    let raw_json = serde_json::to_string(tools_list_result).unwrap_or_default();
    let raw_json_bytes = raw_json.len();
    let estimated_tokens_chars_div_4 = raw_json_bytes.div_ceil(4);
    let estimated_tokens_json_heuristic = estimate_json_tokens(&raw_json);

    let tools = tools_list_result
        .get("tools")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut entries = Vec::with_capacity(tools.len());
    let mut filtered_out_names = Vec::new();
    let mut readonly_true_count = 0usize;
    let mut readonly_false_count = 0usize;
    let mut readonly_missing_count = 0usize;
    let mut tools_with_target_params_count = 0usize;
    let mut tools_without_target_params_count = 0usize;
    let mut overlay_tools = Vec::new();

    for tool in &tools {
        let name = tool
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("<unnamed>")
            .to_owned();

        if FILTERED_OUT_TOOLS.contains(&name.as_str()) {
            filtered_out_names.push(name.clone());
        }
        if name.contains("cursor") || name.contains("overlay") {
            overlay_tools.push(name.clone());
        }

        let annotations = tool.get("annotations");
        let read_only_hint = annotations
            .and_then(|a| a.get("readOnlyHint"))
            .and_then(Value::as_bool);
        let destructive_hint = annotations
            .and_then(|a| a.get("destructiveHint"))
            .and_then(Value::as_bool);
        let idempotent_hint = annotations
            .and_then(|a| a.get("idempotentHint"))
            .and_then(Value::as_bool);
        let open_world_hint = annotations
            .and_then(|a| a.get("openWorldHint"))
            .and_then(Value::as_bool);

        match read_only_hint {
            Some(true) => readonly_true_count += 1,
            Some(false) => readonly_false_count += 1,
            None => readonly_missing_count += 1,
        }

        let mut target_params = Vec::new();
        if let Some(props) = tool
            .get("inputSchema")
            .and_then(|s| s.get("properties"))
            .and_then(Value::as_object)
        {
            for param in TARGET_APP_PARAM_NAMES {
                if props.contains_key(*param) {
                    target_params.push((*param).to_owned());
                }
            }
        }
        if target_params.is_empty() {
            tools_without_target_params_count += 1;
        } else {
            tools_with_target_params_count += 1;
        }

        let entry_bytes = serde_json::to_string(tool).map(|s| s.len()).unwrap_or(0);
        entries.push(ToolInspectionEntry {
            name,
            read_only_hint,
            destructive_hint,
            idempotent_hint,
            open_world_hint,
            target_params,
            raw_json_bytes: entry_bytes,
        });
    }

    let total_tools = tools.len();
    let filtered_tools_count = total_tools.saturating_sub(filtered_out_names.len());

    ToolInventoryAnalysis {
        total_tools,
        filtered_tools_count,
        filtered_out_names,
        raw_json_bytes,
        estimated_tokens_chars_div_4,
        estimated_tokens_json_heuristic,
        readonly_true_count,
        readonly_false_count,
        readonly_missing_count,
        tools_with_target_params_count,
        tools_without_target_params_count,
        overlay_tools,
        entries,
    }
}

/// Token count estimator tuned for JSON tool schemas (punctuation + identifier
/// chunks approximate BPE tokenizers like o200k_base / DeepSeek BPE better
/// than plain bytes/4 alone).
fn estimate_json_tokens(s: &str) -> usize {
    let mut tokens = 0usize;
    let mut word_len = 0usize;
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            word_len += 1;
        } else {
            if word_len > 0 {
                tokens += word_len.div_ceil(4);
                word_len = 0;
            }
            if !ch.is_ascii_whitespace() {
                // JSON structural punctuation is commonly merged in pairs/triples in BPE,
                // so count ~0.6 tokens per punctuation character on average.
                tokens += 1;
            }
        }
    }
    if word_len > 0 {
        tokens += word_len.div_ceil(4);
    }
    // Discount merged JSON quotes/colons/commas (~0.72x empirically on OpenAI/DeepSeek BPE).
    (tokens * 72).div_ceil(100)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AppPolicyDecision {
    Allow,
    Deny { reason: String },
    UnidentifiableTarget,
}

/// Evaluate local `apps_allow` / `apps_deny` policy against an identifiable target app.
pub fn evaluate_app_policy(
    target_app_or_bundle: Option<&str>,
    apps_allow: &[String],
    apps_deny: &[String],
) -> AppPolicyDecision {
    let Some(target) = target_app_or_bundle.filter(|t| !t.trim().is_empty()) else {
        return AppPolicyDecision::UnidentifiableTarget;
    };
    let normalized = target.to_ascii_lowercase();
    for denied in apps_deny {
        if normalized == denied.to_ascii_lowercase()
            || normalized.contains(&denied.to_ascii_lowercase())
        {
            return AppPolicyDecision::Deny {
                reason: format!("target '{target}' matches apps_deny entry '{denied}'"),
            };
        }
    }
    if !apps_allow.is_empty() {
        let allowed = apps_allow.iter().any(|entry| {
            let e = entry.to_ascii_lowercase();
            normalized == e || normalized.contains(&e)
        });
        if !allowed {
            return AppPolicyDecision::Deny {
                reason: format!("target '{target}' is not in apps_allow"),
            };
        }
    }
    AppPolicyDecision::Allow
}
