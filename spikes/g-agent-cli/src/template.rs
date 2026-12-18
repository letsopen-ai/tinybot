//! Fixed non-interactive CLI command templates for `codex exec` and `claude -p`
//! (tinyBot design v7 §5.3, §12 Gate `G-agent`).
//!
//! Security invariant: user-provided `task` prompt text is NEVER interpolated
//! into `argv` or executed via a shell. It is transmitted strictly over `stdin`.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::json;

/// Supported local agent CLI tools (v7 §5.2 `agent_codex` / `agent_claude`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind {
    Codex,
    Claude,
}

impl AgentKind {
    pub fn binary_name(self) -> &'static str {
        match self {
            AgentKind::Codex => "codex",
            AgentKind::Claude => "claude",
        }
    }
}

/// Verified sandbox profiles for `codex exec` (`codex-cli 0.178.0`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CodexSandboxMode {
    /// Strictest writable sandbox: macOS Seatbelt `workspace-write` confined
    /// strictly to `[workdir]` (excludes `/tmp` and `$TMPDIR`), `approval_policy="never"`.
    WorkspaceWriteStrict,
    /// `workspace-write` allowing `[workdir, /tmp, $TMPDIR]` for build tools
    /// that require system temporary directories, `approval_policy="never"`.
    WorkspaceWriteWithTmp,
    /// Read-only Seatbelt sandbox (`--sandbox read-only`), `approval_policy="never"`.
    ReadOnly,
}

/// Verified sandbox/permission profiles for `claude -p` (`Claude Code 2.1.351`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClaudeSandboxProfile {
    /// Strictest confinement (`--restricted`): removes Bash/code execution and
    /// WebFetch, confines file tools strictly to `cwd`, ignores user/project/local
    /// settings, skips MCP (`--strict-mcp-config`), refuses `bypassPermissions`,
    /// auto-denies any prompt (`--permission-prompts none`).
    Restricted,
    /// Coding-agent profile with macOS Seatbelt-sandboxed Bash: enables
    /// `sandbox.enabled = true`, `autoAllowBashIfSandboxed = true`,
    /// `allowUnsandboxedCommands = false`, explicitly denies reading sensitive
    /// credential dirs, ignores external settings (`--setting-sources ""`),
    /// skips MCP (`--strict-mcp-config`), and auto-denies any out-of-cwd tool
    /// prompt (`--permission-prompts none`).
    SandboxedBash,
}

/// Fixed template selection for spawning a local agent CLI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CommandTemplate {
    Codex(CodexSandboxMode),
    Claude(ClaudeSandboxProfile),
}

impl CommandTemplate {
    pub fn kind(self) -> AgentKind {
        match self {
            CommandTemplate::Codex(_) => AgentKind::Codex,
            CommandTemplate::Claude(_) => AgentKind::Claude,
        }
    }

    pub fn strictest_for(kind: AgentKind) -> Self {
        match kind {
            AgentKind::Codex => CommandTemplate::Codex(CodexSandboxMode::WorkspaceWriteStrict),
            AgentKind::Claude => CommandTemplate::Claude(ClaudeSandboxProfile::Restricted),
        }
    }
}

/// Concrete, shell-free process invocation plan produced from a fixed template.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommandPlan {
    pub kind: AgentKind,
    pub binary: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    /// Prompt text delivered exclusively via `stdin`, never in `args`.
    pub stdin_prompt: String,
    /// Optional path passed to `codex exec -o <path>` for clean final-message extraction.
    pub output_last_message_file: Option<PathBuf>,
}

/// Build the exact fixed `argv` template for `codex exec` or `claude -p`.
///
/// The `task` text is stored exclusively in `CommandPlan.stdin_prompt` and is
/// never placed in `args`, preventing CLI flag smuggling and shell injection.
pub fn build_command_plan(
    template: CommandTemplate,
    binary: PathBuf,
    canonical_cwd: PathBuf,
    task: String,
    output_last_message_file: Option<PathBuf>,
) -> CommandPlan {
    match template {
        CommandTemplate::Codex(mode) => {
            let sandbox_arg = match mode {
                CodexSandboxMode::WorkspaceWriteStrict | CodexSandboxMode::WorkspaceWriteWithTmp => {
                    "workspace-write"
                }
                CodexSandboxMode::ReadOnly => "read-only",
            };

            let mut args = vec![
                "exec".to_string(),
                "--sandbox".to_string(),
                sandbox_arg.to_string(),
                "--cd".to_string(),
                canonical_cwd.to_string_lossy().into_owned(),
                "--skip-git-repo-check".to_string(),
                "--ephemeral".to_string(),
                "--ignore-user-config".to_string(),
                "--ignore-rules".to_string(),
                "--color".to_string(),
                "never".to_string(),
                "-c".to_string(),
                "approval_policy=\"never\"".to_string(),
            ];

            if matches!(mode, CodexSandboxMode::WorkspaceWriteStrict) {
                args.push("-c".to_string());
                args.push("sandbox_workspace_write.exclude_slash_tmp=true".to_string());
                args.push("-c".to_string());
                args.push("sandbox_workspace_write.exclude_tmpdir_env_var=true".to_string());
            }

            if let Some(ref out_file) = output_last_message_file {
                args.push("-o".to_string());
                args.push(out_file.to_string_lossy().into_owned());
            }

            // `-` forces Codex to read the prompt exclusively from stdin.
            args.push("-".to_string());

            CommandPlan {
                kind: AgentKind::Codex,
                binary,
                args,
                cwd: canonical_cwd,
                stdin_prompt: task,
                output_last_message_file,
            }
        }
        CommandTemplate::Claude(profile) => {
            let mut args = vec!["-p".to_string()];

            match profile {
                ClaudeSandboxProfile::Restricted => {
                    args.push("--restricted".to_string());
                    args.push("--permission-mode".to_string());
                    args.push("acceptEdits".to_string());
                    args.push("--permission-prompts".to_string());
                    args.push("none".to_string());
                    args.push("--strict-mcp-config".to_string());
                    args.push("--no-session-persistence".to_string());
                    args.push("--no-chrome".to_string());
                    args.push("--disable-slash-commands".to_string());
                    args.push("--input-format".to_string());
                    args.push("text".to_string());
                    args.push("--output-format".to_string());
                    args.push("text".to_string());
                }
                ClaudeSandboxProfile::SandboxedBash => {
                    let settings = json!({
                        "sandbox": {
                            "enabled": true,
                            "autoAllowBashIfSandboxed": true,
                            "allowUnsandboxedCommands": false,
                            "filesystem": {
                                "denyRead": [
                                    "~/.ssh",
                                    "~/.codex",
                                    "~/.claude",
                                    "~/.aws",
                                    "~/.gnupg",
                                    "~/Library/Keychains"
                                ]
                            }
                        }
                    })
                    .to_string();

                    args.push("--permission-mode".to_string());
                    args.push("acceptEdits".to_string());
                    args.push("--permission-prompts".to_string());
                    args.push("none".to_string());
                    args.push("--strict-mcp-config".to_string());
                    args.push("--no-session-persistence".to_string());
                    args.push("--no-chrome".to_string());
                    args.push("--disable-slash-commands".to_string());
                    args.push("--setting-sources".to_string());
                    args.push(String::new());
                    args.push("--settings".to_string());
                    args.push(settings);
                    args.push("--input-format".to_string());
                    args.push("text".to_string());
                    args.push("--output-format".to_string());
                    args.push("text".to_string());
                }
            }

            CommandPlan {
                kind: AgentKind::Claude,
                binary,
                args,
                cwd: canonical_cwd,
                stdin_prompt: task,
                output_last_message_file: None,
            }
        }
    }
}

/// Resolve an executable name on a `PATH` string without invoking a shell.
pub fn resolve_binary_on_path(binary_name: &str, path_env: Option<&OsStr>) -> Option<PathBuf> {
    let path_var = path_env?;
    for dir in std::env::split_paths(path_var) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let candidate = dir.join(binary_name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

/// Discover an official CLI binary (`codex` or `claude`) using the current `PATH`.
pub fn discover_cli_binary(kind: AgentKind) -> Option<PathBuf> {
    let path_env = std::env::var_os("PATH");
    resolve_binary_on_path(kind.binary_name(), path_env.as_deref())
}

#[cfg(unix)]
fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    match std::fs::metadata(path) {
        Ok(meta) => meta.is_file() && (meta.permissions().mode() & 0o111 != 0),
        Err(_) => false,
    }
}

#[cfg(not(unix))]
fn is_executable_file(path: &Path) -> bool {
    path.is_file()
}
