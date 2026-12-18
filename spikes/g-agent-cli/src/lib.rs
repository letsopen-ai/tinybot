//! Phase 0 Gate `G-agent` spike: non-interactive local agent CLI delegation
//! for `codex exec` and `claude -p` (tinyBot design v7 §5.2, §5.3, §8, §12).

pub mod policy;
pub mod runner;
pub mod template;

pub use policy::{
    AuthorizedFolder, FolderMode, FolderPolicy, PolicyError, canonical_credential_roots,
};
pub use runner::{
    AgentError, AgentExecutor, AgentRunRequest, AgentRunResult, DEFAULT_MAX_OUTPUT_BYTES,
    EnvPolicy, truncate_utf8_bytes,
};
pub use template::{
    AgentKind, ClaudeSandboxProfile, CodexSandboxMode, CommandPlan, CommandTemplate,
    build_command_plan, discover_cli_binary, resolve_binary_on_path,
};
