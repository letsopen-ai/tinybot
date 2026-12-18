//! Local agent CLI executor with process-group timeout termination,
//! bounded 64 KiB output capture, and zero credential inspection.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::policy::{FolderPolicy, PolicyError};
use crate::template::{CommandPlan, CommandTemplate, build_command_plan, resolve_binary_on_path};

/// Default per-stream text truncation limit matching v7 §6.5 (64 KiB).
pub const DEFAULT_MAX_OUTPUT_BYTES: usize = 64 * 1024;

#[derive(Debug, Error)]
pub enum AgentError {
    #[error(transparent)]
    Policy(#[from] PolicyError),

    #[error("local agent CLI `{binary}` not found on PATH")]
    BinaryNotFound { binary: String },

    #[error("failed to spawn `{binary}`: {source}")]
    SpawnFailed { binary: PathBuf, source: io::Error },

    #[error("failed to manage process I/O: {0}")]
    Io(#[from] io::Error),
}

/// Controls how environment variables are passed to the spawned CLI.
#[derive(Debug, Clone, Default)]
pub enum EnvPolicy {
    /// Production default (v7 §5.3): inherit the user's environment so the
    /// official CLI locates its own login state without tinyBot ever reading,
    /// copying, logging, or uploading any credential files.
    #[default]
    Inherit,
    /// Isolated environment (for automated unauthenticated / missing-binary
    /// tests without touching the host user's real `$HOME`, `~/.codex`, or
    /// `~/.claude`).
    Isolated(BTreeMap<String, String>),
}

/// Input parameters for a single non-interactive local agent CLI invocation.
#[derive(Debug, Clone)]
pub struct AgentRunRequest {
    pub template: CommandTemplate,
    /// Target working directory: either `alias:/relative-path` (preferred v7
    /// wire format) or a raw path validated against `FolderPolicy`.
    pub cwd_ref: String,
    pub cwd_is_alias_ref: bool,
    /// Prompt text delivered exclusively on `stdin`.
    pub task: String,
    /// Hard wall-clock timeout; on expiry the entire process group is SIGKILLed.
    pub timeout: Duration,
    /// Maximum bytes retained per stream (`stdout`, `stderr`, `final_message`).
    pub max_output_bytes: usize,
    /// Optional explicit binary path (used by deterministic tests for mock CLIs).
    pub binary_override: Option<PathBuf>,
    /// Environment inheritance policy.
    pub env_policy: EnvPolicy,
    /// When true for Codex, captures the clean last assistant message via `-o`.
    pub capture_codex_last_message: bool,
}

impl AgentRunRequest {
    pub fn for_alias(
        template: CommandTemplate,
        alias_ref: impl Into<String>,
        task: impl Into<String>,
        timeout: Duration,
    ) -> Self {
        Self {
            template,
            cwd_ref: alias_ref.into(),
            cwd_is_alias_ref: true,
            task: task.into(),
            timeout,
            max_output_bytes: DEFAULT_MAX_OUTPUT_BYTES,
            binary_override: None,
            env_policy: EnvPolicy::Inherit,
            capture_codex_last_message: true,
        }
    }
}

/// Outcome of a single local agent CLI execution.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentRunResult {
    pub plan: CommandPlan,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub is_unauthenticated: bool,
    pub elapsed_ms: u64,
    pub stdout: String,
    pub stdout_truncated: bool,
    pub stdout_total_bytes: usize,
    pub stderr: String,
    pub stderr_truncated: bool,
    pub stderr_total_bytes: usize,
    /// Clean final assistant message (from `codex exec -o` when present,
    /// otherwise trimmed `stdout` for `claude -p`).
    pub final_message: String,
    pub final_message_truncated: bool,
}

/// Executes local agent CLIs against a `FolderPolicy`.
#[derive(Debug, Clone)]
pub struct AgentExecutor {
    policy: FolderPolicy,
}

impl AgentExecutor {
    pub fn new(policy: FolderPolicy) -> Self {
        Self { policy }
    }

    pub fn run(&self, req: &AgentRunRequest) -> Result<AgentRunResult, AgentError> {
        // 1. Enforce local rw folder authorization + symlink & credential hard-reject.
        let canonical_cwd = if req.cwd_is_alias_ref {
            self.policy.resolve_rw_alias_ref(&req.cwd_ref)?
        } else {
            self.policy.validate_rw_path(Path::new(&req.cwd_ref))?
        };

        // 2. Resolve binary strictly without a shell.
        let binary = match &req.binary_override {
            Some(path) => path.clone(),
            None => {
                let path_env: Option<OsString> = match &req.env_policy {
                    EnvPolicy::Inherit => std::env::var_os("PATH"),
                    EnvPolicy::Isolated(vars) => vars.get("PATH").map(OsString::from),
                };
                let bin_name = req.template.kind().binary_name();
                resolve_binary_on_path(bin_name, path_env.as_deref()).ok_or_else(|| {
                    AgentError::BinaryNotFound {
                        binary: bin_name.to_string(),
                    }
                })?
            }
        };

        // 3. Optional private temp file for `codex exec -o` final message capture.
        let last_msg_guard = if req.capture_codex_last_message
            && matches!(req.template, CommandTemplate::Codex(_))
        {
            Some(TempLastMessageFile::create()?)
        } else {
            None
        };

        let plan = build_command_plan(
            req.template,
            binary,
            canonical_cwd,
            req.task.clone(),
            last_msg_guard.as_ref().map(|g| g.path.clone()),
        );

        let started = Instant::now();
        let mut cmd = Command::new(&plan.binary);
        cmd.args(&plan.args)
            .current_dir(&plan.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        match &req.env_policy {
            EnvPolicy::Inherit => {
                // Inherit user environment untouched; never read or inspect CLI credentials.
            }
            EnvPolicy::Isolated(vars) => {
                cmd.env_clear();
                for (k, v) in vars {
                    cmd.env(k, v);
                }
            }
        }

        // Start child in its own session & process group (`setsid`), which:
        // (a) detaches from any controlling terminal so interactive login prompts
        //     cannot read `/dev/tty`, and
        // (b) gives the child its own PGID == child.pid so `kill(-pgid, SIGKILL)`
        //     terminates the entire process tree (child + grandchildren).
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // SAFETY: `setsid()` is async-signal-safe per POSIX.1-2008.
            unsafe {
                cmd.pre_exec(|| {
                    if libc::setsid() == -1 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }

        let mut child = cmd.spawn().map_err(|source| AgentError::SpawnFailed {
            binary: plan.binary.clone(),
            source,
        })?;
        let child_pid = child.id();

        // Write prompt exclusively over stdin on a helper thread so large prompts
        // cannot deadlock while stdout/stderr pipes are drained concurrently.
        let stdin_pipe = child.stdin.take();
        let prompt_bytes = plan.stdin_prompt.as_bytes().to_vec();
        let stdin_handle = thread::spawn(move || {
            if let Some(mut stdin) = stdin_pipe {
                let _ = stdin.write_all(&prompt_bytes);
                let _ = stdin.flush();
                // Closing stdin signals EOF to `codex exec -` and `claude -p`.
            }
        });

        let cap = req.max_output_bytes;
        let stdout_pipe = child.stdout.take();
        let stdout_handle = thread::spawn(move || read_bounded(stdout_pipe, cap));

        let stderr_pipe = child.stderr.take();
        let stderr_handle = thread::spawn(move || read_bounded(stderr_pipe, cap));

        let mut timed_out = false;
        let exit_status = loop {
            match child.try_wait()? {
                Some(status) => break Some(status),
                None => {
                    if started.elapsed() >= req.timeout {
                        timed_out = true;
                        kill_process_tree(child_pid);
                        let status = child.wait().ok();
                        wait_for_process_group_exit(child_pid, Duration::from_millis(500));
                        break status;
                    }
                    let remaining = req.timeout.saturating_sub(started.elapsed());
                    thread::sleep(remaining.min(Duration::from_millis(10)));
                }
            }
        };

        // Ensure no stray descendants outlive even a normal exit if a child
        // backgrounded anything before exiting.
        if !timed_out {
            kill_process_tree(child_pid);
        }

        let _ = stdin_handle.join();
        let stdout_cap = stdout_handle.join().unwrap_or_default();
        let stderr_cap = stderr_handle.join().unwrap_or_default();

        let (stdout, stdout_truncated) = finalize_utf8(stdout_cap.bytes, stdout_cap.truncated, cap);
        let (stderr, stderr_truncated) = finalize_utf8(stderr_cap.bytes, stderr_cap.truncated, cap);

        let (final_message, final_message_truncated) =
            if let Some(ref guard) = last_msg_guard
                && let Ok(raw) = std::fs::read(&guard.path)
                && !raw.is_empty()
            {
                let was_over = raw.len() > cap;
                let kept = if was_over { raw[..cap].to_vec() } else { raw };
                finalize_utf8(kept, was_over, cap)
            } else {
                (stdout.trim().to_string(), stdout_truncated)
            };

        let exit_code = exit_status.and_then(|s| s.code());
        let is_unauthenticated =
            !timed_out && exit_code != Some(0) && looks_unauthenticated(&stdout, &stderr);

        Ok(AgentRunResult {
            plan,
            exit_code,
            timed_out,
            is_unauthenticated,
            elapsed_ms: started.elapsed().as_millis() as u64,
            stdout,
            stdout_truncated,
            stdout_total_bytes: stdout_cap.total_bytes,
            stderr,
            stderr_truncated,
            stderr_total_bytes: stderr_cap.total_bytes,
            final_message,
            final_message_truncated,
        })
    }
}

#[derive(Default)]
struct BoundedBytes {
    bytes: Vec<u8>,
    total_bytes: usize,
    truncated: bool,
}

fn read_bounded<R: Read>(reader: Option<R>, cap: usize) -> BoundedBytes {
    let Some(mut reader) = reader else {
        return BoundedBytes::default();
    };
    let mut out = BoundedBytes {
        bytes: Vec::with_capacity(cap.min(8192)),
        total_bytes: 0,
        truncated: false,
    };
    let mut buf = [0u8; 8192];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                out.total_bytes = out.total_bytes.saturating_add(n);
                let remaining = cap.saturating_sub(out.bytes.len());
                if remaining > 0 {
                    let take = remaining.min(n);
                    out.bytes.extend_from_slice(&buf[..take]);
                    if take < n {
                        out.truncated = true;
                    }
                } else {
                    out.truncated = true;
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    out
}

/// Safely truncate arbitrary bytes into a valid UTF-8 string whose byte length
/// never exceeds `cap`.
pub fn truncate_utf8_bytes(bytes: &[u8], cap: usize) -> (String, bool) {
    let was_over = bytes.len() > cap;
    let slice = if was_over { &bytes[..cap] } else { bytes };
    finalize_utf8(slice.to_vec(), was_over, cap)
}

fn finalize_utf8(mut bytes: Vec<u8>, mut truncated: bool, cap: usize) -> (String, bool) {
    if bytes.len() > cap {
        bytes.truncate(cap);
        truncated = true;
    }

    // If truncation split a multi-byte UTF-8 sequence at the tail, trim the
    // incomplete trailing sequence so we never emit replacement chars due to
    // our own byte cap.
    if truncated && let Err(err) = std::str::from_utf8(&bytes) && err.error_len().is_none() {
        // Incomplete multi-byte UTF-8 sequence at the very end.
        bytes.truncate(err.valid_up_to());
    }

    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    if text.len() > cap {
        // Guard against lossy replacement expanding length beyond `cap`.
        let mut end = cap;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        truncated = true;
    }
    (text, truncated)
}

fn looks_unauthenticated(stdout: &str, stderr: &str) -> bool {
    let combined = format!("{stdout}\n{stderr}").to_ascii_lowercase();
    combined.contains("not logged in")
        || combined.contains("please run /login")
        || combined.contains("run `codex login`")
        || combined.contains("codex_api_key")
        || combined.contains("anthropic_api_key")
        || combined.contains("authentication required")
}

/// Terminate the entire process group led by `pgid`.
#[cfg(unix)]
pub fn kill_process_tree(pgid: u32) {
    if pgid == 0 {
        return;
    }
    let pgid = pgid as libc::pid_t;
    // SAFETY: `kill(-pgid, SIGKILL)` signals every process in process group `pgid`.
    unsafe {
        let _ = libc::kill(-pgid, libc::SIGKILL);
        let _ = libc::kill(pgid, libc::SIGKILL);
    }
}

#[cfg(not(unix))]
pub fn kill_process_tree(_pgid: u32) {}

/// Poll until no process remains in process group `pgid` (`kill(-pgid, 0)` returns `ESRCH`).
#[cfg(unix)]
fn wait_for_process_group_exit(pgid: u32, max_wait: Duration) {
    let deadline = Instant::now() + max_wait;
    let pgid = pgid as libc::pid_t;
    while Instant::now() < deadline {
        // SAFETY: signal 0 only probes existence without delivering a signal.
        let rc = unsafe { libc::kill(-pgid, 0) };
        if rc == -1 && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
            return;
        }
        unsafe {
            let _ = libc::kill(-pgid, libc::SIGKILL);
        }
        thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(not(unix))]
fn wait_for_process_group_exit(_pgid: u32, _max_wait: Duration) {}

/// Check whether a specific PID is still alive on Unix (`kill(pid, 0) == 0` or `EPERM`).
#[cfg(unix)]
pub fn is_pid_alive(pid: u32) -> bool {
    let pid = pid as libc::pid_t;
    // SAFETY: signal 0 probes process existence without sending a signal.
    let rc = unsafe { libc::kill(pid, 0) };
    if rc == 0 {
        return true;
    }
    io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

/// Private temporary directory (`0700`) holding `codex exec -o` output, removed on drop.
struct TempLastMessageFile {
    dir: PathBuf,
    path: PathBuf,
}

impl TempLastMessageFile {
    fn create() -> io::Result<Self> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(0);

        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("tinybot-g-agent-{pid}-{nanos}-{seq}"));
        std::fs::create_dir_all(&dir)?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
        }

        let path = dir.join("last-message.txt");
        Ok(Self { dir, path })
    }
}

impl Drop for TempLastMessageFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
