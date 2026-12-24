//! Thin-envelope protocol types: the 10 frames of design v7 §6.4 plus four
//! for owner-started remote updates.
//!
//! Wire-level compatibility with `@tinybots/protocol` is verified by round-trip
//! unit tests against `packages/protocol/test-vectors/frames.json`.

use std::collections::BTreeMap;
use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The allowed thin-envelope frame types (design v7 §6.4 and remote updates).
///
/// Explicitly excludes settings mutation, local rule edits, resume-from-pause,
/// telemetry toggles, and package installation frames. `update` only says
/// "update now"; it carries no address, key or package.
pub const FRAME_TYPES: [&str; 14] = [
    "hello",
    "challenge",
    "auth",
    "status",
    "ping",
    "pong",
    "call",
    "result",
    "cancel",
    "revoked",
    "hub_features",
    "update",
    "update_info",
    "update_status",
];

#[derive(Debug)]
pub enum ProtocolError {
    Json(serde_json::Error),
    Validation(String),
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Json(err) => write!(f, "JSON protocol error: {err}"),
            Self::Validation(msg) => write!(f, "Protocol validation error: {msg}"),
        }
    }
}

impl std::error::Error for ProtocolError {}

impl From<serde_json::Error> for ProtocolError {
    fn from(value: serde_json::Error) -> Self {
        Self::Json(value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Macos,
    Windows,
    Linux,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolKind {
    Screen,
    Fs,
    Run,
    Agent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Chat,
    Routine,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResultStatus {
    Ok,
    RejectedLocal,
    Paused,
    Busy,
    TooLarge,
    Cancelled,
    Timeout,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(untagged)]
pub enum JsonRpcId {
    String(String),
    Number(i64),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpToolDefinition {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(rename = "inputSchema")]
    pub input_schema: Map<String, Value>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolDescriptor {
    pub def: McpToolDefinition,
    pub kind: ToolKind,
    pub readonly: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpToolsCallParams {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arguments: Option<Map<String, Value>>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpToolsCallRequest {
    pub jsonrpc: String,
    pub id: JsonRpcId,
    pub method: String,
    pub params: McpToolsCallParams,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpJsonRpcResponse {
    pub jsonrpc: String,
    pub id: Option<JsonRpcId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdatePhase {
    Waiting,
    Downloading,
    Installing,
    Restarting,
    UpToDate,
    Failed,
}

impl UpdatePhase {
    /// Still running: another request joins this one instead of starting again.
    pub const fn is_active(self) -> bool {
        !matches!(self, Self::UpToDate | Self::Failed)
    }
}

/// One web-started update as the app reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateJob {
    pub id: String,
    pub phase: UpdatePhase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateUnsupportedReason {
    Deb,
    UnsupportedPlatform,
}

/// Request header on the node's WebSocket upgrade listing the extras it accepts.
pub const NODE_CAPS_HEADER: &str = "x-tinybots-node-caps";
pub const NODE_CAPS: &str = "bot-avatar";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case", deny_unknown_fields)]
pub enum Frame {
    Hello {
        m: String,
        hub_id: String,
        platform: Platform,
        node_version: String,
    },
    Challenge {
        nonce: String,
    },
    Auth {
        sig: String,
    },
    Status {
        m: String,
        paused: bool,
        tools_hash: String,
        tools: Vec<ToolDescriptor>,
    },
    Ping {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ts: Option<u64>,
    },
    Pong {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ts: Option<u64>,
    },
    Call {
        m: String,
        id: String,
        bot: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bot_name: Option<String>,
        /// Character id. Only sent to nodes that advertise `bot-avatar`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bot_avatar: Option<String>,
        origin: Origin,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        deadline_ms: Option<u64>,
        mcp: McpToolsCallRequest,
    },
    Result {
        m: String,
        id: String,
        status: ResultStatus,
        ms: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mcp: Option<McpJsonRpcResponse>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    Cancel {
        m: String,
        id: String,
    },
    Revoked {
        m: String,
    },
    HubFeatures {
        remote_update: bool,
    },
    Update {
        m: String,
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<String>,
    },
    UpdateInfo {
        m: String,
        remote: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<UpdateUnsupportedReason>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        job: Option<UpdateJob>,
    },
    UpdateStatus {
        m: String,
        job: UpdateJob,
    },
}

fn require_non_empty(field: &str, value: &str) -> Result<(), ProtocolError> {
    if value.is_empty() {
        return Err(ProtocolError::Validation(format!(
            "field '{field}' must be non-empty"
        )));
    }
    Ok(())
}

impl Frame {
    pub fn from_json_str(input: &str) -> Result<Self, ProtocolError> {
        let frame: Self = serde_json::from_str(input)?;
        frame.validate()?;
        Ok(frame)
    }

    pub fn from_json_value(value: Value) -> Result<Self, ProtocolError> {
        let frame: Self = serde_json::from_value(value)?;
        frame.validate()?;
        Ok(frame)
    }

    pub fn to_json_string(&self) -> Result<String, ProtocolError> {
        self.validate()?;
        Ok(serde_json::to_string(self)?)
    }

    pub fn to_json_value(&self) -> Result<Value, ProtocolError> {
        self.validate()?;
        Ok(serde_json::to_value(self)?)
    }

    pub fn validate(&self) -> Result<(), ProtocolError> {
        match self {
            Self::Hello {
                m,
                hub_id,
                node_version,
                ..
            } => {
                require_non_empty("m", m)?;
                require_non_empty("hub_id", hub_id)?;
                require_non_empty("node_version", node_version)?;
            }
            Self::Challenge { nonce } => {
                require_non_empty("nonce", nonce)?;
            }
            Self::Auth { sig } => {
                require_non_empty("sig", sig)?;
            }
            Self::Status {
                m,
                tools_hash,
                tools,
                ..
            } => {
                require_non_empty("m", m)?;
                require_non_empty("tools_hash", tools_hash)?;
                for tool in tools {
                    require_non_empty("def.name", &tool.def.name)?;
                }
            }
            Self::Ping { .. } | Self::Pong { .. } => {}
            Self::Call {
                m,
                id,
                bot,
                deadline_ms,
                mcp,
                ..
            } => {
                require_non_empty("m", m)?;
                require_non_empty("id", id)?;
                require_non_empty("bot", bot)?;
                if let Some(0) = deadline_ms {
                    return Err(ProtocolError::Validation(
                        "field 'deadline_ms' must be positive".to_string(),
                    ));
                }
                if mcp.jsonrpc != "2.0" {
                    return Err(ProtocolError::Validation(
                        "mcp.jsonrpc must be '2.0'".to_string(),
                    ));
                }
                if mcp.method != "tools/call" {
                    return Err(ProtocolError::Validation(
                        "mcp.method must be 'tools/call'".to_string(),
                    ));
                }
                require_non_empty("mcp.params.name", &mcp.params.name)?;
            }
            Self::Result { m, id, mcp, .. } => {
                require_non_empty("m", m)?;
                require_non_empty("id", id)?;
                if let Some(resp) = mcp {
                    if resp.jsonrpc != "2.0" {
                        return Err(ProtocolError::Validation(
                            "mcp.jsonrpc must be '2.0'".to_string(),
                        ));
                    }
                    if resp.result.is_some() == resp.error.is_some() {
                        return Err(ProtocolError::Validation(
                            "JSON-RPC response must contain exactly one of 'result' or 'error'"
                                .to_string(),
                        ));
                    }
                }
            }
            Self::Cancel { m, id } => {
                require_non_empty("m", m)?;
                require_non_empty("id", id)?;
            }
            Self::Revoked { m } => {
                require_non_empty("m", m)?;
            }
            Self::HubFeatures { .. } => {}
            Self::Update { m, id, version } => {
                require_non_empty("m", m)?;
                require_non_empty("id", id)?;
                if let Some(version) = version {
                    require_non_empty("version", version)?;
                }
            }
            Self::UpdateInfo { m, job, .. } => {
                require_non_empty("m", m)?;
                if let Some(job) = job {
                    require_non_empty("job.id", &job.id)?;
                }
            }
            Self::UpdateStatus { m, job } => {
                require_non_empty("m", m)?;
                require_non_empty("job.id", &job.id)?;
            }
        }
        Ok(())
    }

    pub const fn frame_type(&self) -> &'static str {
        match self {
            Self::Hello { .. } => "hello",
            Self::Challenge { .. } => "challenge",
            Self::Auth { .. } => "auth",
            Self::Status { .. } => "status",
            Self::Ping { .. } => "ping",
            Self::Pong { .. } => "pong",
            Self::Call { .. } => "call",
            Self::Result { .. } => "result",
            Self::Cancel { .. } => "cancel",
            Self::Revoked { .. } => "revoked",
            Self::HubFeatures { .. } => "hub_features",
            Self::Update { .. } => "update",
            Self::UpdateInfo { .. } => "update_info",
            Self::UpdateStatus { .. } => "update_status",
        }
    }

    pub fn machine_id(&self) -> Option<&str> {
        match self {
            Self::Hello { m, .. }
            | Self::Status { m, .. }
            | Self::Call { m, .. }
            | Self::Result { m, .. }
            | Self::Cancel { m, .. }
            | Self::Revoked { m }
            | Self::Update { m, .. }
            | Self::UpdateInfo { m, .. }
            | Self::UpdateStatus { m, .. } => Some(m),
            Self::Challenge { .. }
            | Self::Auth { .. }
            | Self::Ping { .. }
            | Self::Pong { .. }
            | Self::HubFeatures { .. } => None,
        }
    }

    pub fn call_id(&self) -> Option<&str> {
        match self {
            Self::Call { id, .. } | Self::Result { id, .. } | Self::Cancel { id, .. } => Some(id),
            _ => None,
        }
    }

    pub const fn is_node_to_hub(&self) -> bool {
        matches!(
            self,
            Self::Hello { .. }
                | Self::Auth { .. }
                | Self::Status { .. }
                | Self::Ping { .. }
                | Self::Pong { .. }
                | Self::Result { .. }
                | Self::UpdateInfo { .. }
                | Self::UpdateStatus { .. }
        )
    }

    pub const fn is_hub_to_node(&self) -> bool {
        matches!(
            self,
            Self::Challenge { .. }
                | Self::Ping { .. }
                | Self::Pong { .. }
                | Self::Call { .. }
                | Self::Cancel { .. }
                | Self::Revoked { .. }
                | Self::HubFeatures { .. }
                | Self::Update { .. }
        )
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use serde::Deserialize;
    use serde_json::Value;

    use super::*;

    const SHARED_VECTORS_JSON: &str =
        include_str!("../../../packages/protocol/test-vectors/frames.json");

    #[derive(Deserialize)]
    struct VectorFile {
        version: u32,
        valid: Vec<ValidVector>,
        invalid: Vec<InvalidVector>,
    }

    #[derive(Deserialize)]
    struct ValidVector {
        name: String,
        direction: String,
        frame: Value,
    }

    #[derive(Deserialize)]
    struct InvalidVector {
        name: String,
        reason: String,
        frame: Value,
    }

    #[test]
    fn shared_vectors_round_trip_with_wire_parity() {
        let vectors: VectorFile =
            serde_json::from_str(SHARED_VECTORS_JSON).expect("parse shared frames.json");
        assert_eq!(vectors.version, 1);

        let mut seen_types = BTreeSet::new();
        let mut seen_statuses = BTreeSet::new();
        let mut seen_kinds = BTreeSet::new();
        let mut seen_origins = BTreeSet::new();

        for vector in vectors.valid {
            let parsed = Frame::from_json_value(vector.frame.clone())
                .unwrap_or_else(|err| panic!("valid vector '{}' failed: {err}", vector.name));
            let round_tripped = parsed
                .to_json_value()
                .unwrap_or_else(|err| panic!("serialize vector '{}' failed: {err}", vector.name));

            assert_eq!(
                round_tripped, vector.frame,
                "wire-level round-trip mismatch for vector '{}'",
                vector.name
            );

            match vector.direction.as_str() {
                "node_to_hub" => {
                    assert!(parsed.is_node_to_hub(), "{}", vector.name);
                    assert!(!parsed.is_hub_to_node(), "{}", vector.name);
                }
                "hub_to_node" => {
                    assert!(parsed.is_hub_to_node(), "{}", vector.name);
                    assert!(!parsed.is_node_to_hub(), "{}", vector.name);
                }
                "both" => {
                    assert!(parsed.is_node_to_hub(), "{}", vector.name);
                    assert!(parsed.is_hub_to_node(), "{}", vector.name);
                }
                other => panic!("unexpected direction '{other}'"),
            }

            seen_types.insert(parsed.frame_type());
            if let Frame::Result { status, .. } = &parsed {
                seen_statuses.insert(*status);
            }
            if let Frame::Status { tools, .. } = &parsed {
                for tool in tools {
                    seen_kinds.insert(tool.kind);
                }
            }
            if let Frame::Call { origin, .. } = &parsed {
                seen_origins.insert(*origin);
            }
        }

        let expected_types: BTreeSet<&str> = FRAME_TYPES.into_iter().collect();
        assert_eq!(seen_types, expected_types);
        assert_eq!(seen_statuses.len(), 7);
        assert_eq!(seen_kinds.len(), 4);
        assert_eq!(seen_origins.len(), 2);
    }

    #[test]
    fn shared_invalid_vectors_are_rejected() {
        let vectors: VectorFile =
            serde_json::from_str(SHARED_VECTORS_JSON).expect("parse shared frames.json");

        for vector in vectors.invalid {
            let parsed = Frame::from_json_value(vector.frame);
            assert!(
                parsed.is_err(),
                "invalid vector '{}' ({}) should have been rejected",
                vector.name,
                vector.reason
            );
        }
    }
}
