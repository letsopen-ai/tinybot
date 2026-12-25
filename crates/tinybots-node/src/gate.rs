//! Protocol gate rules enforced on every inbound/outbound frame (v7 §6.4, §9.2).

use std::fmt;

use tinybots_protocol::{Frame, ResultStatus};

/// 1.6 MiB post-JSON frame guard decided in Phase 0 (`1,677,721` bytes).
pub const MAX_RESULT_FRAME_BYTES: usize = 1_677_721;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GateRejection {
    UnknownOrInvalidFrame,
    WrongDirection { frame_type: &'static str },
    UnexpectedFrame { frame_type: &'static str },
    IdentityMismatch { expected: String, got: String },
}

impl GateRejection {
    /// Identity forgery drops the connection (v7 §9.2); other bad frames are discarded.
    pub const fn is_connection_fatal(&self) -> bool {
        matches!(self, Self::IdentityMismatch { .. })
    }
}

impl fmt::Display for GateRejection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownOrInvalidFrame => write!(f, "unknown or invalid frame"),
            Self::WrongDirection { frame_type } => {
                write!(f, "frame '{frame_type}' has the wrong direction")
            }
            Self::UnexpectedFrame { frame_type } => {
                write!(f, "frame '{frame_type}' is not allowed in this stage")
            }
            Self::IdentityMismatch { expected, got } => {
                write!(
                    f,
                    "frame machine_id mismatch: expected '{expected}', got '{got}'"
                )
            }
        }
    }
}

/// Validates a parsed inbound frame after authentication.
///
/// - only hub→node frames are accepted;
/// - any frame carrying `m` must carry this node's own `machine_id`;
/// - handshake-only frames (`hello`, `auth`, `status`, `result`, `challenge`)
///   are not allowed on an authenticated session.
pub fn validate_authenticated_inbound(
    frame: &Frame,
    machine_id: &str,
) -> Result<(), GateRejection> {
    if !frame.is_hub_to_node() {
        return Err(GateRejection::WrongDirection {
            frame_type: frame.frame_type(),
        });
    }
    if let Some(m) = frame.machine_id()
        && m != machine_id
    {
        return Err(GateRejection::IdentityMismatch {
            expected: machine_id.to_string(),
            got: m.to_string(),
        });
    }
    match frame {
        Frame::Ping { .. }
        | Frame::Pong { .. }
        | Frame::Call { .. }
        | Frame::Cancel { .. }
        | Frame::Revoked { .. }
        | Frame::HubFeatures { .. }
        | Frame::Update { .. } => Ok(()),
        other => Err(GateRejection::UnexpectedFrame {
            frame_type: other.frame_type(),
        }),
    }
}

/// Replaces an oversized result frame with a compact `too_large` result.
/// Returns the frame to send and its serialized JSON string.
pub fn encode_result_with_cap(frame: Frame, max_bytes: usize) -> (Frame, String) {
    let json = frame.to_json_string().unwrap_or_default();
    if !json.is_empty() && json.len() <= max_bytes {
        return (frame, json);
    }

    let (m, id, ms) = match &frame {
        Frame::Result { m, id, ms, .. } => (m.clone(), id.clone(), *ms),
        _ => (String::new(), String::new(), 0),
    };
    let capped = Frame::Result {
        m,
        id,
        status: ResultStatus::TooLarge,
        ms,
        mcp: None,
        error: Some(format!(
            "Result frame exceeds the local {max_bytes}-byte post-JSON limit"
        )),
    };
    let capped_json = capped.to_json_string().unwrap_or_else(|_| {
        // The capped frame is valid by construction; this is a defensive fallback.
        "{\"t\":\"result\",\"m\":\"invalid\",\"id\":\"invalid\",\"status\":\"too_large\",\"ms\":0}"
            .to_string()
    });
    (capped, capped_json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tinybots_protocol::{McpJsonRpcResponse, Origin};

    #[test]
    fn rejects_wrong_machine_and_wrong_direction() {
        let call = Frame::Call {
            m: "m_other".to_string(),
            id: "run:tc".to_string(),
            bot: "bot".to_string(),
            bot_name: None,
            bot_avatar: None,
            origin: Origin::Chat,
            deadline_ms: None,
            mcp: tinybots_protocol::McpToolsCallRequest {
                jsonrpc: "2.0".to_string(),
                id: tinybots_protocol::JsonRpcId::String("run:tc".to_string()),
                method: "tools/call".to_string(),
                params: tinybots_protocol::McpToolsCallParams {
                    name: "click".to_string(),
                    arguments: None,
                    extra: Default::default(),
                },
                extra: Default::default(),
            },
        };
        let err = validate_authenticated_inbound(&call, "m_self").expect_err("wrong m");
        assert!(matches!(err, GateRejection::IdentityMismatch { .. }));
        assert!(err.is_connection_fatal());

        let status = Frame::Status {
            m: "m_self".to_string(),
            paused: false,
            tools_hash: "sha256:x".to_string(),
            tools: Vec::new(),
        };
        let err = validate_authenticated_inbound(&status, "m_self").expect_err("wrong dir");
        assert!(matches!(err, GateRejection::WrongDirection { .. }));
        assert!(!err.is_connection_fatal());

        let challenge = Frame::Challenge {
            nonce: "n".to_string(),
        };
        let err =
            validate_authenticated_inbound(&challenge, "m_self").expect_err("unexpected stage");
        assert!(matches!(err, GateRejection::UnexpectedFrame { .. }));
    }

    #[test]
    fn oversized_result_is_replaced_with_too_large() {
        let frame = Frame::Result {
            m: "m_self".to_string(),
            id: "run:tc".to_string(),
            status: ResultStatus::Ok,
            ms: 12,
            mcp: Some(McpJsonRpcResponse {
                jsonrpc: "2.0".to_string(),
                id: Some(tinybots_protocol::JsonRpcId::String("run:tc".to_string())),
                result: Some(serde_json::json!({ "data": "x".repeat(100) })),
                error: None,
                extra: Default::default(),
            }),
            error: None,
        };
        let (capped, json) = encode_result_with_cap(frame.clone(), 50);
        assert!(matches!(
            capped,
            Frame::Result {
                status: ResultStatus::TooLarge,
                ..
            }
        ));
        assert!(json.len() <= 200);
        let (kept, kept_json) = encode_result_with_cap(frame, 10_000);
        assert!(matches!(
            kept,
            Frame::Result {
                status: ResultStatus::Ok,
                ..
            }
        ));
        assert!(kept_json.len() < 10_000);
    }
}
