//! Local agent CLI tools: `agent_codex` and `agent_claude`.
//!
//! Both use the fixed non-interactive templates proven in the G-agent spike,
//! deliver `task` only over stdin, run in any working folder that is not on the
//! local deny list, use the user's environment/PATH, and return the final
//! answer plus success state.
//! Missing binaries and unauthenticated CLIs produce short actionable messages.
//! Credentials are never read or returned.

use std::fs;
use std::io::{self, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::Value;
use tinybots_protocol::ResultStatus;

use crate::executor::{ExecutionOutcome, ExecutionRequest};
use crate::executors::path_env::ProgramResolver;
use crate::executors::process::{
    DEFAULT_MAX_OUTPUT_BYTES, ProcessError, ProcessOutcome, ProcessSpec, Tail, run_process,
    tail_from_bytes,
};
use crate::executors::{respond, tool_error};
use crate::permissions::folders::authorize_working_directory;
use crate::permissions::settings::Settings;
use crate::provider_log::log_provider_error;

#[derive(Clone, Copy, PartialEq, Eq)]
enum AgentKind {
    Codex,
    Claude,
}

impl AgentKind {
    fn binary_name(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
        }
    }

    fn display_name(self) -> &'static str {
        match self {
            Self::Codex => "Codex CLI",
            Self::Claude => "Claude Code CLI",
        }
    }

    fn from_tool(tool_name: &str) -> Option<Self> {
        match tool_name {
            "agent_codex" => Some(Self::Codex),
            "agent_claude" => Some(Self::Claude),
            _ => None,
        }
    }
}

pub async fn execute(
    request: &ExecutionRequest,
    settings: &Settings,
    home_dir: Option<&Path>,
    config_dir: Option<&Path>,
    resolver: &ProgramResolver,
) -> ExecutionOutcome {
    let log_path = config_dir.map(|dir| dir.join("provider-errors.jsonl"));
    let provider = AgentKind::from_tool(&request.tool_name)
        .map(|kind| kind.binary_name())
        .unwrap_or("agent");
    let Some(kind) = AgentKind::from_tool(&request.tool_name) else {
        return tool_error(
            request,
            format!("unsupported agent tool '{}'", request.tool_name),
        );
    };
    let task = match required_string(request, "task") {
        Ok(task) => task,
        Err(reason) => return tool_error(request, reason),
    };
    let cwd = match required_string(request, "cwd") {
        Ok(cwd) => cwd,
        Err(reason) => return tool_error(request, reason),
    };
    if task.contains('\0') {
        return tool_error(request, "argument 'task' contains a NUL byte");
    }

    let enabled = match kind {
        AgentKind::Codex => settings.agents.codex,
        AgentKind::Claude => settings.agents.claude,
    };
    if !enabled {
        return tool_error(
            request,
            format!("{} is turned off in local settings", kind.display_name()),
        );
    }

    let settings_for_auth = settings.clone();
    let home = home_dir.map(Path::to_path_buf);
    let cwd_for_auth = cwd.clone();
    let resolved_cwd = match tokio::task::spawn_blocking(move || {
        authorize_working_directory(&settings_for_auth, home.as_deref(), &cwd_for_auth)
    })
    .await
    {
        Ok(Ok(path)) => path,
        Ok(Err(reason)) => return tool_error(request, reason),
        Err(_) => return tool_error(request, "could not authorize working directory"),
    };
    let Some(program) = resolver.resolve_async(kind.binary_name()).await else {
        log_provider_error(
            log_path.as_deref(),
            provider,
            None,
            None,
            Some("not_installed"),
            &missing_message(kind),
            Some(&task),
            None,
        );
        return tool_error(request, missing_message(kind));
    };
    let prompt_for_log = task.clone();
    let path_env = resolver.path_env();

    let timeout_min = settings.agents.timeout_min.max(1);
    let timeout = Duration::from_secs(u64::from(timeout_min) * 60);

    // Created before the process guard so dropping/aborting the future kills
    // the child first, then removes the temporary output directory.
    let temp = if kind == AgentKind::Codex {
        match tokio::task::spawn_blocking(AgentTemp::new).await {
            Ok(Ok(temp)) => Some(temp),
            Ok(Err(err)) => {
                return tool_error(
                    request,
                    format!("could not create temporary output file for codex: {err}"),
                );
            }
            Err(_) => return tool_error(request, "could not create temporary output file"),
        }
    } else {
        None
    };

    let args = build_args(
        kind,
        &resolved_cwd,
        temp.as_ref().map(|temp| temp.path.as_path()),
    );
    let spec = ProcessSpec {
        program,
        args,
        cwd: resolved_cwd.clone(),
        path_env,
        stdin_data: Some(task.into_bytes()),
        timeout,
        max_output: DEFAULT_MAX_OUTPUT_BYTES,
    };

    match run_process(spec, &request.cancel).await {
        Err(ProcessError::Spawn { source }) => {
            let message = format!(
                "could not start {}: {source}. Check that {} is installed and usable on this computer.",
                kind.binary_name(),
                kind.display_name()
            );
            log_provider_error(
                log_path.as_deref(),
                provider,
                None,
                None,
                Some("spawn_failed"),
                &message,
                Some(&prompt_for_log),
                None,
            );
            tool_error(request, message)
        }
        Ok(ProcessOutcome::TimedOut) => {
            let message = format!(
                "{} timed out after {timeout_min} minute(s) and was killed",
                kind.binary_name()
            );
            log_provider_error(
                log_path.as_deref(),
                provider,
                None,
                None,
                Some("timeout"),
                &message,
                Some(&prompt_for_log),
                None,
            );
            ExecutionOutcome::error(ResultStatus::Timeout, message)
        }
        Ok(ProcessOutcome::Cancelled) => ExecutionOutcome::error(
            ResultStatus::Cancelled,
            format!("{} was cancelled and killed", kind.binary_name()),
        ),
        Ok(ProcessOutcome::Exited {
            exit_code,
            stdout,
            stderr,
        }) => {
            let succeeded = exit_code == Some(0);
            if !succeeded && looks_unauthenticated(&stdout, &stderr) {
                let message = unauthenticated_message(kind);
                log_provider_error(
                    log_path.as_deref(),
                    provider,
                    None,
                    None,
                    Some("unauthenticated"),
                    &message,
                    Some(&prompt_for_log),
                    None,
                );
                return tool_error(request, message);
            }

            let codex_output = temp.as_ref().map(|temp| temp.path.clone());
            let stderr_snapshot = stderr.text.clone();
            let final_answer = tokio::task::spawn_blocking(move || {
                final_answer(
                    codex_output.as_deref(),
                    &stdout,
                    &stderr,
                    DEFAULT_MAX_OUTPUT_BYTES,
                )
            })
            .await
            .unwrap_or_else(|_| "could not read final answer".to_string());
            let code = exit_code
                .map(|code| code.to_string())
                .unwrap_or_else(|| "terminated by signal".to_string());
            if !succeeded {
                let detail = if !stderr_snapshot.trim().is_empty() {
                    stderr_snapshot
                } else {
                    final_answer.clone()
                };
                log_provider_error(
                    log_path.as_deref(),
                    provider,
                    None,
                    extract_http_status(&detail),
                    Some(&code),
                    &detail,
                    Some(&prompt_for_log),
                    extract_request_id(&detail),
                );
            }
            let text = format!("succeeded: {succeeded}\nexit_code: {code}\n\n{final_answer}");
            respond(request, text, false)
        }
    }
}

fn build_args(kind: AgentKind, cwd: &Path, output_file: Option<&Path>) -> Vec<String> {
    let cwd = cwd.to_string_lossy().into_owned();
    match kind {
        AgentKind::Codex => {
            let mut args = vec![
                "exec".to_string(),
                "--sandbox".to_string(),
                "workspace-write".to_string(),
                "--cd".to_string(),
                cwd,
                "--skip-git-repo-check".to_string(),
                "--ephemeral".to_string(),
                "--ignore-user-config".to_string(),
                "--ignore-rules".to_string(),
                "--color".to_string(),
                "never".to_string(),
                "-c".to_string(),
                "approval_policy=\"never\"".to_string(),
                "-c".to_string(),
                "sandbox_workspace_write.exclude_slash_tmp=true".to_string(),
                "-c".to_string(),
                "sandbox_workspace_write.exclude_tmpdir_env_var=true".to_string(),
            ];
            if let Some(output_file) = output_file {
                args.push("-o".to_string());
                args.push(output_file.to_string_lossy().into_owned());
            }
            args.push("-".to_string());
            args
        }
        AgentKind::Claude => vec![
            "-p".to_string(),
            "--restricted".to_string(),
            "--permission-mode".to_string(),
            "acceptEdits".to_string(),
            "--permission-prompts".to_string(),
            "none".to_string(),
            "--strict-mcp-config".to_string(),
            "--no-session-persistence".to_string(),
            "--no-chrome".to_string(),
            "--disable-slash-commands".to_string(),
            "--input-format".to_string(),
            "text".to_string(),
            "--output-format".to_string(),
            "text".to_string(),
        ],
    }
}

fn final_answer(codex_output: Option<&Path>, stdout: &Tail, stderr: &Tail, cap: usize) -> String {
    if let Some(path) = codex_output
        && let Ok(tail) = read_tail_file(path, cap)
        && !tail.text.is_empty()
    {
        return tail.rendered();
    }
    let stdout_text = stdout.rendered();
    if !stdout_text.trim().is_empty() {
        return stdout_text.trim_end().to_string();
    }
    let stderr_text = stderr.rendered();
    if !stderr_text.trim().is_empty() {
        return stderr_text.trim_end().to_string();
    }
    "(no output)".to_string()
}

fn read_tail_file(path: &Path, cap: usize) -> io::Result<Tail> {
    let mut file = fs::File::open(path)?;
    let len = file.metadata()?.len();
    let start = len.saturating_sub(cap as u64);
    if start > 0 {
        file.seek(SeekFrom::Start(start))?;
    }
    let mut bytes = Vec::new();
    use std::io::Read;
    file.read_to_end(&mut bytes)?;
    // For a file longer than the cap, keep the reported total length.
    let mut tail = tail_from_bytes(&bytes, cap);
    if start > 0 {
        tail.total_bytes = len;
        tail.truncated = true;
    }
    Ok(tail)
}

fn looks_unauthenticated(stdout: &Tail, stderr: &Tail) -> bool {
    let combined = format!("{}\n{}", stdout.text, stderr.text).to_ascii_lowercase();
    combined.contains("not logged in")
        || combined.contains("please run /login")
        || combined.contains("codex login")
        || combined.contains("codex_api_key")
        || combined.contains("anthropic_api_key")
        || combined.contains("authentication required")
        || combined.contains("login required")
        || combined.contains("please sign in")
}

fn missing_message(kind: AgentKind) -> String {
    match kind {
        AgentKind::Codex => {
            "codex is not installed on this computer or not found on PATH. Install Codex CLI on this computer, then try again.".to_string()
        }
        AgentKind::Claude => {
            "claude is not installed on this computer or not found on PATH. Install Claude Code on this computer, then try again.".to_string()
        }
    }
}

fn unauthenticated_message(kind: AgentKind) -> String {
    match kind {
        AgentKind::Codex => {
            "codex is not signed in on this computer. Open a terminal and run `codex login`, then try again.".to_string()
        }
        AgentKind::Claude => {
            "claude is not signed in on this computer. Open a terminal and run `claude` and sign in, then try again.".to_string()
        }
    }
}

fn extract_http_status(text: &str) -> Option<u16> {
    text.split(|ch: char| !ch.is_ascii_digit())
        .filter(|token| token.len() == 3)
        .find_map(|token| token.parse::<u16>().ok())
        .filter(|status| (400..=599).contains(status))
}

fn extract_request_id(text: &str) -> Option<&str> {
    for marker in [
        "x-request-id:",
        "request-id:",
        "openai-request-id:",
        "cf-aig-log-id:",
    ] {
        if let Some(index) = text.to_ascii_lowercase().find(marker) {
            let rest = text[index + marker.len()..].trim_start();
            let token = rest
                .split_whitespace()
                .next()?
                .trim_matches(|ch: char| matches!(ch, '"' | '\'' | ',' | ';'));
            if !token.is_empty() {
                return Some(token);
            }
        }
    }
    None
}

fn required_string(request: &ExecutionRequest, key: &str) -> Result<String, String> {
    match request.arguments.as_ref().and_then(|args| args.get(key)) {
        Some(Value::String(value)) => Ok(value.clone()),
        Some(_) => Err(format!("argument '{key}' must be a string")),
        None => Err(format!("missing required argument '{key}'")),
    }
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct AgentTemp {
    dir: PathBuf,
    path: PathBuf,
}

impl AgentTemp {
    fn new() -> io::Result<Self> {
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "tinybots-agent-{}-{nanos}-{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
        }
        let path = dir.join("last-message.txt");
        Ok(Self { dir, path })
    }
}

impl Drop for AgentTemp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}
