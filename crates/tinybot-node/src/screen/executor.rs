//! `ToolExecutor` for cua-driver tools. Forwards to the current generation,
//! downsamples screenshots, maps resized-screenshot coordinates back to the
//! daemon's image space, truncates text to 64 KB, and forwards cancellation.

use std::sync::{Arc, Mutex as StdMutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use tinybot_protocol::{JsonRpcError, McpJsonRpcResponse, ResultStatus};

use crate::executor::{ExecutionOutcome, ExecutionRequest, ExecutorFuture, ToolExecutor};

use super::host::ScreenHost;
use super::mcp::McpError;
use super::screenshot::{
    DownsampleError, MAX_FRAME_BYTES, MAX_LONG_EDGE_PX, downsample_screenshot,
};

pub const MAX_TEXT_BYTES: usize = 64 * 1024;

const SCREENSHOT_TOOLS: &[&str] = &["get_desktop_state", "get_window_state"];

const COORD_KEYS: &[&str] = &[
    "x", "y", "from_x", "from_y", "to_x", "to_y", "start_x", "start_y", "end_x", "end_y", "x1",
    "y1", "x2", "y2", "delta_x", "delta_y", "offset_x", "offset_y",
];

/// Executes screen tools through the live cua-driver generation owned by
/// `ScreenHost`. Screenshot coordinate scaling uses the ratio between the
/// original screenshot dimensions and the image returned to the model.
pub struct ScreenExecutor {
    host: Arc<ScreenHost>,
    scale: Arc<StdMutex<f64>>,
}

impl ScreenExecutor {
    pub fn new(host: Arc<ScreenHost>) -> Arc<Self> {
        Arc::new(Self {
            host,
            scale: Arc::new(StdMutex::new(1.0)),
        })
    }
}

impl ToolExecutor for ScreenExecutor {
    fn execute(&self, request: ExecutionRequest) -> ExecutorFuture {
        let host = Arc::clone(&self.host);
        let scale_state = Arc::clone(&self.scale);
        Box::pin(async move {
            let tool_name = request.tool_name.clone();
            let is_screenshot = SCREENSHOT_TOOLS.contains(&tool_name.as_str());
            let current_scale = scale_state.lock().map(|guard| *guard).unwrap_or(1.0);
            let mut args = Value::Object(request.arguments.clone().unwrap_or_default());
            if is_screenshot {
                if let Value::Object(map) = &mut args {
                    map.insert("max_image_dimension".to_string(), json!(MAX_LONG_EDGE_PX));
                }
            } else if current_scale != 1.0 {
                scale_coordinates(&mut args, current_scale);
            }

            let generation = match host.generation_for_call() {
                Ok(generation) => generation,
                Err(reason) => {
                    return mcp_error_outcome(&request, -32603, reason, None);
                }
            };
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

            let processed = if is_screenshot {
                process_screenshot_result(result, &scale_state)
            } else {
                let mut result = result;
                truncate_text_blocks(&mut result, MAX_TEXT_BYTES);
                Ok(result)
            };
            match processed {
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

fn process_screenshot_result(
    mut result: Value,
    scale_state: &StdMutex<f64>,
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
                    ProcessError::Invalid("screenshot content is missing base64 data".into())
                })?
                .to_string();
            let decoded = STANDARD.decode(encoded.as_bytes()).map_err(|err| {
                ProcessError::Invalid(format!("screenshot base64 could not be decoded: {err}"))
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
            observed_scale = Some(ratio);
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
    if let Some(ratio) = observed_scale
        && let Ok(mut guard) = scale_state.lock()
    {
        *guard = ratio;
    }
    truncate_text_blocks(&mut result, MAX_TEXT_BYTES);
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
        let truncated = truncate_utf8(text, max_bytes).to_string();
        if let Some(object) = item.as_object_mut() {
            object.insert("text".to_string(), Value::String(truncated));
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

fn scale_coordinates(value: &mut Value, scale: f64) {
    match value {
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if COORD_KEYS.contains(&key.as_str()) {
                    if let Some(number) = item.as_f64() {
                        *item = scaled_number(number * scale, item);
                    }
                } else {
                    scale_coordinates(item, scale);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                scale_coordinates(item, scale);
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
