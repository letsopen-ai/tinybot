//! `ToolExecutor` for cua-driver tools. Forwards to the current generation,
//! downsamples every image in a result, maps resized-screenshot coordinates
//! back to the daemon's image space, limits text and structured content, and
//! forwards cancellation.

use std::sync::{Arc, Mutex as StdMutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use tinybots_protocol::{JsonRpcError, McpJsonRpcResponse, ResultStatus};

use crate::executor::{ExecutionOutcome, ExecutionRequest, ExecutorFuture, ToolExecutor};

use super::host::ScreenHost;
use super::mcp::McpError;
use super::screenshot::{
    DownsampleError, MAX_FRAME_BYTES, MAX_LONG_EDGE_PX, downsample_screenshot,
};

pub const MAX_TEXT_BYTES: usize = 64 * 1024;
pub const MAX_STRUCTURED_BYTES: usize = 64 * 1024;

const SCALE_SOURCE_TOOLS: &[&str] = &["get_desktop_state", "get_window_state"];

const POINTER_KEYBOARD_TOOLS: &[&str] = &[
    "click",
    "double_click",
    "right_click",
    "drag",
    "type_text",
    "press_key",
    "hotkey",
    "scroll",
    "move_cursor",
];

const POSITION_KEYS: &[&str] = &["x", "y", "from_x", "from_y", "to_x", "to_y"];

const TEXT_TRUNCATION_NOTE: &str = "\n[truncated to 64 KB]";
const STRUCTURED_OMISSION_NOTE: &str = "[structuredContent omitted: exceeded the 64 KB limit]";

#[derive(Debug, Clone, Copy)]
struct CoordinateScale {
    generation: Option<u64>,
    scale: f64,
}

/// Executes screen tools through the live cua-driver generation owned by
/// `ScreenHost`. Screenshot coordinate scaling uses the ratio between the
/// original screenshot dimensions and the image returned to the model, and
/// resets whenever the daemon generation changes.
pub struct ScreenExecutor {
    host: Arc<ScreenHost>,
    scale: Arc<StdMutex<CoordinateScale>>,
}

impl ScreenExecutor {
    pub fn new(host: Arc<ScreenHost>) -> Arc<Self> {
        Arc::new(Self {
            host,
            scale: Arc::new(StdMutex::new(CoordinateScale {
                generation: None,
                scale: 1.0,
            })),
        })
    }
}

impl ToolExecutor for ScreenExecutor {
    fn execute(&self, request: ExecutionRequest) -> ExecutorFuture {
        let host = Arc::clone(&self.host);
        let scale_state = Arc::clone(&self.scale);
        Box::pin(async move {
            let tool_name = request.tool_name.clone();
            let generation = match host.generation_for_call() {
                Ok(generation) => generation,
                Err(reason) => {
                    return mcp_error_outcome(&request, -32603, reason, None);
                }
            };

            let current_scale = {
                let mut guard = scale_state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if guard.generation != Some(generation.seq) {
                    guard.generation = Some(generation.seq);
                    guard.scale = 1.0;
                }
                guard.scale
            };

            let mut args = Value::Object(request.arguments.clone().unwrap_or_default());
            if host.tool_accepts_max_image_dimension(&tool_name)
                && let Value::Object(map) = &mut args
            {
                map.insert("max_image_dimension".to_string(), json!(MAX_LONG_EDGE_PX));
            }
            if current_scale != 1.0 && POINTER_KEYBOARD_TOOLS.contains(&tool_name.as_str()) {
                scale_positions(&mut args, current_scale);
            }

            let mcp = Arc::clone(&generation.mcp);
            let result = match mcp
                .call_tool_cancellable(&tool_name, args, &request.cancel)
                .await
            {
                Ok(result) => result,
                Err(McpError::Cancelled) => {
                    return ExecutionOutcome::error(ResultStatus::Cancelled, "Cancelled");
                }
                Err(McpError::Rpc {
                    code,
                    message,
                    data,
                }) => {
                    return mcp_error_outcome(&request, code, message, data);
                }
                Err(McpError::Closed) => {
                    return mcp_error_outcome(
                        &request,
                        -32603,
                        "cua-driver is no longer running; the call result is unknown and was not replayed"
                            .to_string(),
                        None,
                    );
                }
                Err(err) => {
                    return mcp_error_outcome(
                        &request,
                        -32603,
                        format!("cua-driver call failed: {err}"),
                        None,
                    );
                }
            };

            match process_result(&tool_name, result, generation.seq, &scale_state) {
                Ok(result) => {
                    let response = McpJsonRpcResponse {
                        jsonrpc: "2.0".to_string(),
                        id: Some(request.mcp.id.clone()),
                        result: Some(result),
                        error: None,
                        extra: Default::default(),
                    };
                    ExecutionOutcome::ok(response)
                }
                Err(ProcessError::TooLarge(reason)) => {
                    ExecutionOutcome::error(ResultStatus::TooLarge, reason)
                }
                Err(ProcessError::Invalid(reason)) => {
                    mcp_error_outcome(&request, -32603, reason, None)
                }
            }
        })
    }
}

fn mcp_error_outcome(
    request: &ExecutionRequest,
    code: i64,
    message: String,
    data: Option<Value>,
) -> ExecutionOutcome {
    let response = McpJsonRpcResponse {
        jsonrpc: "2.0".to_string(),
        id: Some(request.mcp.id.clone()),
        result: None,
        error: Some(JsonRpcError {
            code,
            message,
            data,
            extra: Default::default(),
        }),
        extra: Default::default(),
    };
    ExecutionOutcome::ok(response)
}

enum ProcessError {
    TooLarge(String),
    Invalid(String),
}

fn process_result(
    tool_name: &str,
    mut result: Value,
    generation: u64,
    scale_state: &StdMutex<CoordinateScale>,
) -> Result<Value, ProcessError> {
    let mut observed_scale: Option<f64> = None;
    if let Some(content) = result.get_mut("content").and_then(Value::as_array_mut) {
        for item in content {
            if item.get("type").and_then(Value::as_str) != Some("image") {
                continue;
            }
            let encoded = item
                .get("data")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ProcessError::Invalid("image content is missing base64 data".into())
                })?
                .to_string();
            let decoded = STANDARD.decode(encoded.as_bytes()).map_err(|err| {
                ProcessError::Invalid(format!("image base64 could not be decoded: {err}"))
            })?;
            let downsampled = downsample_screenshot(&decoded, MAX_LONG_EDGE_PX, MAX_FRAME_BYTES)
                .map_err(|err| match err {
                    DownsampleError::TooLarge { .. } => ProcessError::TooLarge(err.to_string()),
                    other => ProcessError::Invalid(other.to_string()),
                })?;
            let ratio = if downsampled.width > 0 && downsampled.orig_width != downsampled.width {
                f64::from(downsampled.orig_width) / f64::from(downsampled.width)
            } else if downsampled.height > 0 && downsampled.orig_height != downsampled.height {
                f64::from(downsampled.orig_height) / f64::from(downsampled.height)
            } else {
                1.0
            };
            if SCALE_SOURCE_TOOLS.contains(&tool_name) {
                observed_scale = Some(ratio);
            }
            if let Some(object) = item.as_object_mut() {
                object.insert(
                    "data".to_string(),
                    Value::String(STANDARD.encode(&downsampled.bytes)),
                );
                object.insert("mimeType".to_string(), Value::String(downsampled.mime_type));
                if object.contains_key("width") {
                    object.insert("width".to_string(), json!(downsampled.width));
                }
                if object.contains_key("height") {
                    object.insert("height".to_string(), json!(downsampled.height));
                }
            }
        }
    }
    if let Some(ratio) = observed_scale {
        let mut guard = scale_state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.generation == Some(generation) {
            guard.scale = ratio;
        }
    }
    truncate_text_blocks(&mut result, MAX_TEXT_BYTES);
    drop_large_structured_content(&mut result, MAX_STRUCTURED_BYTES);
    Ok(result)
}

fn truncate_text_blocks(result: &mut Value, max_bytes: usize) {
    let Some(content) = result.get_mut("content").and_then(Value::as_array_mut) else {
        return;
    };
    for item in content {
        if item.get("type").and_then(Value::as_str) != Some("text") {
            continue;
        }
        let Some(text) = item.get("text").and_then(Value::as_str) else {
            continue;
        };
        if text.len() <= max_bytes {
            continue;
        }
        let budget = max_bytes.saturating_sub(TEXT_TRUNCATION_NOTE.len());
        let truncated = format!("{}{}", truncate_utf8(text, budget), TEXT_TRUNCATION_NOTE);
        if let Some(object) = item.as_object_mut() {
            object.insert("text".to_string(), Value::String(truncated));
        }
    }
}

fn drop_large_structured_content(result: &mut Value, max_bytes: usize) {
    let too_large = result
        .get("structuredContent")
        .filter(|value| !value.is_null())
        .is_some_and(|value| {
            serde_json::to_string(value)
                .map(|serialized| serialized.len() > max_bytes)
                .unwrap_or(true)
        });
    if !too_large {
        return;
    }
    let Some(object) = result.as_object_mut() else {
        return;
    };
    object.remove("structuredContent");
    let block = json!({
        "type": "text",
        "text": STRUCTURED_OMISSION_NOTE,
    });
    match object.get_mut("content") {
        Some(Value::Array(content)) => content.push(block),
        _ => {
            object.insert("content".to_string(), Value::Array(vec![block]));
        }
    }
}

fn truncate_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn scale_positions(value: &mut Value, scale: f64) {
    match value {
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if POSITION_KEYS.contains(&key.as_str()) {
                    if let Some(number) = item.as_f64() {
                        *item = scaled_number(number * scale, item);
                    }
                } else {
                    scale_positions(item, scale);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                scale_positions(item, scale);
            }
        }
        _ => {}
    }
}

fn scaled_number(value: f64, fallback: &Value) -> Value {
    if !value.is_finite() {
        return fallback.clone();
    }
    let rounded = value.round();
    if (value - rounded).abs() < 1e-9 && rounded >= i64::MIN as f64 && rounded <= i64::MAX as f64 {
        Value::Number(serde_json::Number::from(rounded as i64))
    } else {
        serde_json::Number::from_f64(value)
            .map(Value::Number)
            .unwrap_or_else(|| fallback.clone())
    }
}
