//! Injected view of the private `cua-driver` tool list and its generation.
//!
//! The permission engine never spawns or talks to `cua-driver`; the cua host
//! injects the raw MCP `tools/list` entries and increments the generation on
//! every daemon restart. A generation change always triggers a fresh `status`
//! even when the reported tool hash is unchanged (v7 §6.3).

use serde_json::{Map, Value};

/// Tools filtered out by tinybots' cua layer (G-cua report §4.4):
/// update lookups, software installation, and global driver config writes are
/// never exposed.
pub const FILTERED_OUT_CUA_TOOLS: &[&str] = &[
    "check_for_update",
    "install_ffmpeg",
    "install_extension",
    "set_config",
];

/// One raw cua-driver MCP tool definition plus its `readOnlyHint` annotation.
#[derive(Debug, Clone, PartialEq)]
pub struct CuaTool {
    pub name: String,
    pub description: Option<String>,
    pub input_schema: Map<String, Value>,
    pub read_only_hint: Option<bool>,
}

impl CuaTool {
    pub fn new(
        name: impl Into<String>,
        description: Option<String>,
        input_schema: Map<String, Value>,
        read_only_hint: Option<bool>,
    ) -> Self {
        Self {
            name: name.into(),
            description,
            input_schema,
            read_only_hint,
        }
    }

    /// Parses one entry from an MCP `tools/list` `tools` array.
    pub fn from_json_tool(value: &Value) -> Result<Self, String> {
        let object = value
            .as_object()
            .ok_or_else(|| "cua tool definition is not a JSON object".to_string())?;
        let name = object
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| "cua tool definition has no string 'name'".to_string())?;
        if name.trim().is_empty() || name.contains('\0') {
            return Err("cua tool definition has an invalid name".to_string());
        }
        let description = match object.get("description") {
            None | Some(Value::Null) => None,
            Some(Value::String(text)) => Some(text.clone()),
            Some(_) => return Err(format!("cua tool '{name}' has a non-string description")),
        };
        let input_schema = match object.get("inputSchema") {
            None | Some(Value::Null) => Map::new(),
            Some(Value::Object(schema)) => schema.clone(),
            Some(_) => return Err(format!("cua tool '{name}' has a non-object inputSchema")),
        };
        let read_only_hint = match object.get("annotations") {
            None | Some(Value::Null) => None,
            Some(Value::Object(annotations)) => match annotations.get("readOnlyHint") {
                None | Some(Value::Null) => None,
                Some(Value::Bool(value)) => Some(*value),
                Some(_) => {
                    return Err(format!(
                        "cua tool '{name}' has a non-boolean annotations.readOnlyHint"
                    ));
                }
            },
            Some(_) => return Err(format!("cua tool '{name}' has non-object annotations")),
        };
        Ok(Self {
            name: name.to_string(),
            description,
            input_schema,
            read_only_hint,
        })
    }

    pub fn is_filtered_out(&self) -> bool {
        FILTERED_OUT_CUA_TOOLS.contains(&self.name.as_str())
    }
}

/// The injected cua availability snapshot. `generation` increases whenever a
/// new embedded daemon generation starts.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct CuaAvailability {
    pub generation: u64,
    pub tools: Vec<CuaTool>,
}

impl CuaAvailability {
    pub fn new(generation: u64, tools: Vec<CuaTool>) -> Self {
        Self { generation, tools }
    }

    /// Parses the raw MCP `tools/list` result (`{ "tools": [...] }`).
    pub fn from_tools_list_result(generation: u64, result: &Value) -> Result<Self, String> {
        let tools = result
            .get("tools")
            .and_then(Value::as_array)
            .ok_or_else(|| "cua tools/list result has no 'tools' array".to_string())?;
        let mut parsed = Vec::with_capacity(tools.len());
        for tool in tools {
            parsed.push(CuaTool::from_json_tool(tool)?);
        }
        Ok(Self {
            generation,
            tools: parsed,
        })
    }
}
