//! Open-tool reporting and deterministic `tools_hash` (v7 §6.3, §6.4).

use std::collections::BTreeMap;
use std::fmt::Write as _;

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use tinybots_protocol::{McpToolDefinition, ToolDescriptor, ToolKind};

use crate::policy::ToolSnapshot;

use super::cua::CuaAvailability;
use super::settings::Settings;

pub const FS_LIST: &str = "fs_list";
pub const FS_READ: &str = "fs_read";
pub const FS_WRITE: &str = "fs_write";
pub const RUN_EXEC: &str = "run_exec";
pub const AGENT_CODEX: &str = "agent_codex";
pub const AGENT_CLAUDE: &str = "agent_claude";
pub const AGENT_ANTIGRAVITY: &str = "agent_antigravity";
pub const AGENT_OPENCODE: &str = "agent_opencode";
pub const AGENT_PI: &str = "agent_pi";

fn object_schema(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

fn native_tool(
    name: &str,
    description: &str,
    input_schema: Map<String, Value>,
    kind: ToolKind,
    readonly: bool,
) -> ToolDescriptor {
    ToolDescriptor {
        def: McpToolDefinition {
            name: name.to_string(),
            description: Some(description.to_string()),
            input_schema,
            extra: BTreeMap::new(),
        },
        kind,
        readonly,
    }
}

fn fs_list_tool() -> ToolDescriptor {
    native_tool(
        FS_LIST,
        "List any folder using an absolute path or ~/ path. Defaults to the home folder. Entries inside denied folders can appear by name but cannot be opened.",
        object_schema(json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "Optional absolute path or ~/ path to list. Defaults to ~."
                }
            },
            "additionalProperties": false
        })),
        ToolKind::Fs,
        true,
    )
}

fn fs_read_tool() -> ToolDescriptor {
    native_tool(
        FS_READ,
        "Read a text file using any absolute path or ~/ path. Refused for paths inside folders the user denied and for tinybots' own data folder.",
        object_schema(json!({
            "type": "object",
            "properties": {
                "path": { "type": "string", "description": "Absolute path or ~/ path." }
            },
            "required": ["path"],
            "additionalProperties": false
        })),
        ToolKind::Fs,
        true,
    )
}

fn fs_write_tool() -> ToolDescriptor {
    native_tool(
        FS_WRITE,
        "Write a text file using any absolute path or ~/ path. Refused for paths inside folders the user denied and for tinybots' own data folder.",
        object_schema(json!({
            "type": "object",
            "properties": {
                "path": { "type": "string", "description": "Absolute path or ~/ path." },
                "content": { "type": "string" }
            },
            "required": ["path", "content"],
            "additionalProperties": false
        })),
        ToolKind::Fs,
        false,
    )
}

fn run_exec_tool() -> ToolDescriptor {
    native_tool(
        RUN_EXEC,
        "Run any command found on PATH or an absolute path directly without a shell. Optional cwd defaults to the home folder. Refused for commands on the user's denied list, arguments pointing inside denied folders, and denied commands or paths inside shell/env wrappers.",
        object_schema(json!({
            "type": "object",
            "properties": {
                "cmd": { "type": "string", "description": "Command name on PATH or an absolute path." },
                "args": { "type": "array", "items": { "type": "string" } },
                "cwd": { "type": "string", "description": "Optional working folder (absolute or ~/ path). Defaults to ~." }
            },
            "required": ["cmd"],
            "additionalProperties": false
        })),
        ToolKind::Run,
        false,
    )
}

fn agent_tool(name: &str, cli: &str) -> ToolDescriptor {
    native_tool(
        name,
        &format!(
            "Delegate a task to the locally installed {cli} CLI in any folder that is not denied."
        ),
        object_schema(json!({
            "type": "object",
            "properties": {
                "task": { "type": "string" },
                "cwd": { "type": "string" }
            },
            "required": ["task", "cwd"],
            "additionalProperties": false
        })),
        ToolKind::Agent,
        false,
    )
}

fn native_descriptors(settings: &Settings) -> Vec<ToolDescriptor> {
    let mut tools = Vec::new();

    if settings.files.enabled {
        tools.push(fs_list_tool());
        tools.push(fs_read_tool());
        tools.push(fs_write_tool());
    }
    if settings.commands.enabled {
        tools.push(run_exec_tool());
    }
    if settings.agents.codex {
        tools.push(agent_tool(AGENT_CODEX, "codex"));
    }
    if settings.agents.claude {
        tools.push(agent_tool(AGENT_CLAUDE, "claude"));
    }
    if settings.agents.antigravity {
        tools.push(agent_tool(AGENT_ANTIGRAVITY, "agy"));
    }
    if settings.agents.opencode {
        tools.push(agent_tool(AGENT_OPENCODE, "opencode"));
    }
    if settings.agents.pi {
        tools.push(agent_tool(AGENT_PI, "pi"));
    }

    tools
}

fn cua_descriptor(tool: &super::cua::CuaTool) -> ToolDescriptor {
    ToolDescriptor {
        def: McpToolDefinition {
            name: tool.name.clone(),
            description: tool.description.clone(),
            input_schema: tool.input_schema.clone(),
            extra: BTreeMap::new(),
        },
        kind: ToolKind::Screen,
        // Unknown or missing readOnlyHint defaults to false (v7 §6.4).
        readonly: tool.read_only_hint == Some(true),
    }
}

/// Builds the immutable snapshot of currently open tools.
pub fn build_snapshot(settings: &Settings, cua: &CuaAvailability) -> ToolSnapshot {
    let mut by_name: BTreeMap<String, ToolDescriptor> = BTreeMap::new();

    for descriptor in native_descriptors(settings) {
        by_name.insert(descriptor.def.name.clone(), descriptor);
    }

    if settings.screen.enabled {
        let mut cua_candidates: Vec<(String, ToolDescriptor)> = cua
            .tools
            .iter()
            .filter(|tool| !tool.is_filtered_out())
            .map(|tool| {
                let descriptor = cua_descriptor(tool);
                let canonical = serde_json::to_string(&descriptor).unwrap_or_default();
                (canonical, descriptor)
            })
            .collect();
        // Sort by canonical JSON so duplicate cua names are order-independent too.
        cua_candidates.sort_by(|left, right| left.0.cmp(&right.0));
        for (_, descriptor) in cua_candidates {
            by_name
                .entry(descriptor.def.name.clone())
                .or_insert(descriptor);
        }
    }

    let tools: Vec<ToolDescriptor> = by_name.into_values().collect();
    let tools_hash = compute_tools_hash(&tools);
    ToolSnapshot { tools, tools_hash }
}

/// Deterministic `sha256:<hex>` over the canonical JSON of the sorted tool
/// descriptors (the same tool array carried by the `status` frame, v7 §6.4).
pub fn compute_tools_hash(tools: &[ToolDescriptor]) -> String {
    let mut sorted = tools.to_vec();
    sorted.sort_by(|left, right| {
        left.def.name.cmp(&right.def.name).then_with(|| {
            serde_json::to_string(left)
                .unwrap_or_default()
                .cmp(&serde_json::to_string(right).unwrap_or_default())
        })
    });

    let serialized = serde_json::to_vec(&sorted).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(&serialized);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    format!("sha256:{hex}")
}
