//! Direct single-process Rust host for an embedded private `cua-driver` daemon
//! and its stdio MCP proxy.
//!
//! Spawns both child processes directly via `tokio::process::Command`
//! (POSIX `posix_spawn` / `fork`+`exec`) without LaunchServices (`open`),
//! `NSWorkspace`, or Tauri's shell plugin so macOS TCC responsibility stays
//! attached to the tinyBot host process.

use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::process::{Child, ChildStdin, Command};
use uuid::Uuid;

use crate::mcp::McpStdioClient;

/// Pinned upstream release tag validated by this spike.
pub const PINNED_CUA_TAG: &str = "cua-driver-rs-v0.76.8";
/// Exact upstream commit SHA for `PINNED_CUA_TAG`.
pub const PINNED_CUA_SHA: &str = "afa160b60648a5f5bca5a78b4eff3ad8cdb3ad99";

const DEFAULT_STARTUP_TIMEOUT: Duration = Duration::from_secs(12);
const DEFAULT_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
const HARD_STOP_GRACE: Duration = Duration::from_millis(500);

/// Minimal OS environment keys inherited into embedded children.
const ALLOWED_BASE_ENV: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
];

#[derive(Debug, Error)]
pub enum HostError {
    #[error("invalid host configuration: {0}")]
    Config(String),
    #[error("failed to prepare private socket directory: {0}")]
    SocketDir(String),
    #[error("failed to spawn {process}: {source}")]
    Spawn {
        process: &'static str,
        #[source]
        source: std::io::Error,
    },
    #[error("embedded daemon exited before socket readiness (code={0:?})")]
    ExitedBeforeReady(Option<i32>),
    #[error("embedded daemon did not become ready within {0:?}")]
    StartupTimeout(Duration),
    #[error("embedded daemon metadata mismatch: {0}")]
    MetadataMismatch(String),
    #[error("socket security check failed: {0}")]
    SocketSecurity(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

/// Configuration for the embedded private `cua-driver` host.
#[derive(Debug, Clone)]
pub struct EmbeddedHostConfig {
    /// Absolute path to the pinned `cua-driver` binary.
    pub binary_path: PathBuf,
    /// Advisory bundle identifier of the enclosing tinyBot host app.
    pub host_bundle_id: String,
    /// Optional isolated state root for `CUA_DRIVER_RS_HOME` (keeps tests and
    /// host state isolated from any user-installed `~/.cua-driver`).
    pub isolated_home_dir: Option<PathBuf>,
    /// Disable `CUA_DRIVER_RS_UPDATE_CHECK` (must be `true` in production;
    /// configurable solely so G-cua telemetry tests can run a control case).
    pub disable_update_check: bool,
    /// Disable `/usr/sbin/screencapture` fallback (`CUA_DRIVER_DISABLE_SCREENCAPTURE=1`).
    pub disable_screencapture: bool,
    /// Optional extra environment variables (used only by local HTTP proxy
    /// telemetry-capture tests; never exposed to cloud or model callers).
    pub test_extra_env: BTreeMap<String, String>,
    /// Startup readiness timeout.
    pub startup_timeout: Duration,
    /// Graceful shutdown timeout before `SIGKILL`.
    pub shutdown_timeout: Duration,
}

impl EmbeddedHostConfig {
    pub fn new(binary_path: impl Into<PathBuf>, host_bundle_id: impl Into<String>) -> Self {
        Self {
            binary_path: binary_path.into(),
            host_bundle_id: host_bundle_id.into(),
            isolated_home_dir: None,
            disable_update_check: true,
            disable_screencapture: true,
            test_extra_env: BTreeMap::new(),
            startup_timeout: DEFAULT_STARTUP_TIMEOUT,
            shutdown_timeout: DEFAULT_SHUTDOWN_TIMEOUT,
        }
    }

    /// Resolve binary path from `CUA_DRIVER_BIN` env var, falling back to `PATH`.
    pub fn resolve_binary_from_env() -> Result<PathBuf, HostError> {
        if let Ok(path) = std::env::var("CUA_DRIVER_BIN") {
            let candidate = PathBuf::from(path);
            if candidate.is_file() {
                return Ok(candidate);
            }
            return Err(HostError::Config(format!(
                "CUA_DRIVER_BIN does not point to an existing file: {}",
                candidate.display()
            )));
        }
        Err(HostError::Config(
            "set CUA_DRIVER_BIN to the pinned cua-driver 0.76.8 executable".into(),
        ))
    }

    /// Build the strict allowlisted child environment shared by daemon & MCP proxy.
    pub fn build_child_env(&self, host_pid: u32) -> BTreeMap<String, String> {
        let mut env = BTreeMap::new();
        for key in ALLOWED_BASE_ENV {
            if let Ok(val) = std::env::var(key) {
                env.insert((*key).to_string(), val);
            }
        }
        // Core embedded contract
        env.insert("CUA_DRIVER_EMBEDDED".into(), "1".into());
        env.insert("CUA_DRIVER_HOST_BUNDLE_ID".into(), self.host_bundle_id.clone());
        env.insert("CUA_DRIVER_EMBEDDED_HOST_PID".into(), host_pid.to_string());
        env.insert("CUA_DRIVER_PERMISSION_MODE".into(), "standard".into());

        // Prevent screencapture child prompts in tinyBot's name
        if self.disable_screencapture {
            env.insert("CUA_DRIVER_DISABLE_SCREENCAPTURE".into(), "1".into());
        }

        // Belt-and-suspenders telemetry disable (v7 §7.5 L-telemetry)
        env.insert("DO_NOT_TRACK".into(), "1".into());
        env.insert("CUA_DRIVER_RS_TELEMETRY_ENABLED".into(), "0".into());
        env.insert("CUA_TELEMETRY_ENABLED".into(), "0".into());
        env.insert("CUA_TELEMETRY".into(), "0".into());

        // Disable startup background version check (required in 0.76.8)
        if self.disable_update_check {
            env.insert("CUA_DRIVER_RS_UPDATE_CHECK".into(), "0".into());
        }

        if let Some(home) = &self.isolated_home_dir {
            env.insert(
                "CUA_DRIVER_RS_HOME".into(),
                home.to_string_lossy().into_owned(),
            );
        }

        for (k, v) in &self.test_extra_env {
            env.insert(k.clone(), v.clone());
        }

        env
    }
}

/// Subset of the daemon `metadata` UDS response used for readiness verification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaemonMetadata {
    pub pid: u32,
    pub embedded: bool,
    pub host_bundle_id: Option<String>,
    pub driver_version: String,
    pub contract_version: String,
    pub mcp_protocol_version: String,
}

/// Snapshot describing a live generation of the embedded daemon.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GenerationDescriptor {
    pub generation_id: String,
    pub generation_seq: u64,
    pub daemon_pid: u32,
    pub socket_dir: PathBuf,
    pub socket_path: PathBuf,
    pub socket_dir_mode: u32,
    pub socket_file_mode: u32,
    pub metadata: DaemonMetadata,
    pub startup_ms: u64,
}

struct RunningGeneration {
    descriptor: GenerationDescriptor,
    daemon: Child,
    liveness_stdin: Option<ChildStdin>,
    mcp: Option<McpStdioClient>,
}

impl RunningGeneration {
    fn cleanup_socket_dir(&self) {
        let _ = fs::remove_file(&self.descriptor.socket_path);
        let _ = fs::remove_dir_all(&self.descriptor.socket_dir);
    }
}

/// Manages one private embedded `cua-driver` daemon generation and its MCP proxy.
pub struct EmbeddedDriverHost {
    config: EmbeddedHostConfig,
    generation_seq: u64,
    current: Option<RunningGeneration>,
}

impl EmbeddedDriverHost {
    pub fn new(config: EmbeddedHostConfig) -> Result<Self, HostError> {
        if !config.binary_path.is_absolute() {
            return Err(HostError::Config(format!(
                "binary_path must be absolute: {}",
                config.binary_path.display()
            )));
        }
        if !config.binary_path.is_file() {
            return Err(HostError::Config(format!(
                "binary_path does not exist: {}",
                config.binary_path.display()
            )));
        }
        if config.host_bundle_id.trim().is_empty() {
            return Err(HostError::Config("host_bundle_id must not be empty".into()));
        }
        Ok(Self {
            config,
            generation_seq: 0,
            current: None,
        })
    }

    pub fn descriptor(&self) -> Option<&GenerationDescriptor> {
        self.current.as_ref().map(|g| &g.descriptor)
    }

    pub fn mcp_mut(&mut self) -> Option<&mut McpStdioClient> {
        self.current.as_mut().and_then(|g| g.mcp.as_mut())
    }

    pub fn is_running(&mut self) -> bool {
        let Some(gen) = self.current.as_mut() else {
            return false;
        };
        matches!(gen.daemon.try_wait(), Ok(None))
    }

    /// Start a new embedded daemon generation + stdio MCP proxy.
    pub async fn start(&mut self) -> Result<GenerationDescriptor, HostError> {
        if self.current.is_some() {
            self.stop().await?;
        }

        let started_at = Instant::now();
        self.generation_seq += 1;
        let gen_id = Uuid::new_v4().to_string();
        let short_rand = &gen_id[..8];
        let host_pid = std::process::id();

        let (socket_dir, socket_path) = create_private_socket_dir(host_pid, short_rand)?;
        let child_env = self.config.build_child_env(host_pid);

        // Child 1: private embedded daemon spawned directly (NO LaunchServices / shell plugin).
        let mut daemon_cmd = Command::new(&self.config.binary_path);
        daemon_cmd
            .args([
                "serve",
                "--embedded",
                "--parent-liveness-stdio",
                "--no-permissions-gate",
                "--no-automation-prompts",
                "--socket",
                &socket_path.to_string_lossy(),
                "--host-bundle-id",
                &self.config.host_bundle_id,
                "--permission-mode",
                "standard",
            ])
            .env_clear()
            .envs(&child_env)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut daemon = daemon_cmd.spawn().map_err(|source| HostError::Spawn {
            process: "cua-driver serve --embedded",
            source,
        })?;
        let daemon_pid = daemon.id().ok_or_else(|| {
            HostError::Config("spawned daemon has no process ID".into())
        })?;
        let liveness_stdin = daemon.stdin.take();

        // Drain daemon stderr on a background task so pipe buffer never blocks.
        if let Some(stderr) = daemon.stderr.take() {
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(_)) = lines.next_line().await {}
            });
        }

        // Wait for private socket readiness + validate metadata handshake.
        let metadata = match wait_for_daemon_ready(
            &mut daemon,
            &socket_path,
            self.config.startup_timeout,
        )
        .await
        {
            Ok(meta) => meta,
            Err(err) => {
                drop(liveness_stdin);
                let _ = daemon.start_kill();
                let _ = daemon.wait().await;
                let _ = fs::remove_dir_all(&socket_dir);
                return Err(err);
            }
        };

        if metadata.pid != daemon_pid {
            drop(liveness_stdin);
            let _ = daemon.start_kill();
            let _ = daemon.wait().await;
            let _ = fs::remove_dir_all(&socket_dir);
            return Err(HostError::MetadataMismatch(format!(
                "socket reported pid {} != spawned pid {}",
                metadata.pid, daemon_pid
            )));
        }
        if !metadata.embedded {
            drop(liveness_stdin);
            let _ = daemon.start_kill();
            let _ = daemon.wait().await;
            let _ = fs::remove_dir_all(&socket_dir);
            return Err(HostError::MetadataMismatch(
                "daemon metadata did not confirm embedded=true".into(),
            ));
        }

        // Verify socket directory (0700) and socket file (0600) permissions.
        let dir_meta = fs::symlink_metadata(&socket_dir)?;
        let sock_meta = fs::symlink_metadata(&socket_path)?;
        let socket_dir_mode = dir_meta.permissions().mode() & 0o777;
        let socket_file_mode = sock_meta.permissions().mode() & 0o777;
        if socket_dir_mode != 0o700 {
            drop(liveness_stdin);
            let _ = daemon.start_kill();
            let _ = daemon.wait().await;
            let _ = fs::remove_dir_all(&socket_dir);
            return Err(HostError::SocketSecurity(format!(
                "socket directory mode is {:o}, expected 700",
                socket_dir_mode
            )));
        }
        if !sock_meta.file_type().is_socket() || socket_file_mode != 0o600 {
            drop(liveness_stdin);
            let _ = daemon.start_kill();
            let _ = daemon.wait().await;
            let _ = fs::remove_dir_all(&socket_dir);
            return Err(HostError::SocketSecurity(format!(
                "socket file mode is {:o} (is_socket={}), expected 600 socket",
                socket_file_mode,
                sock_meta.file_type().is_socket()
            )));
        }

        // Child 2: stdio MCP proxy talking to our private socket.
        let mcp = match McpStdioClient::spawn(
            &self.config.binary_path,
            &socket_path,
            &self.config.host_bundle_id,
            &child_env,
        ) {
            Ok(client) => client,
            Err(err) => {
                drop(liveness_stdin);
                let _ = daemon.start_kill();
                let _ = daemon.wait().await;
                let _ = fs::remove_dir_all(&socket_dir);
                return Err(err);
            }
        };

        let descriptor = GenerationDescriptor {
            generation_id: gen_id,
            generation_seq: self.generation_seq,
            daemon_pid,
            socket_dir,
            socket_path,
            socket_dir_mode,
            socket_file_mode,
            metadata,
            startup_ms: started_at.elapsed().as_millis() as u64,
        };

        self.current = Some(RunningGeneration {
            descriptor: descriptor.clone(),
            daemon,
            liveness_stdin,
            mcp: Some(mcp),
        });

        Ok(descriptor)
    }

    /// Graceful orderly shutdown: closes MCP proxy first, then closes liveness
    /// pipe and waits for daemon exit before cleaning up the private socket dir.
    pub async fn stop(&mut self) -> Result<Duration, HostError> {
        let started = Instant::now();
        let Some(mut gen) = self.current.take() else {
            return Ok(Duration::ZERO);
        };

        // 1. Close MCP proxy first (v7 §7.2).
        if let Some(mut mcp) = gen.mcp.take() {
            mcp.shutdown().await;
        }

        // 2. Close liveness stdin pipe to signal orderly daemon exit.
        if let Some(mut liveness) = gen.liveness_stdin.take() {
            let _ = liveness.shutdown().await;
            drop(liveness);
        }

        match tokio::time::timeout(self.config.shutdown_timeout, gen.daemon.wait()).await {
            Ok(_) => {}
            Err(_) => {
                let _ = gen.daemon.start_kill();
                let _ = gen.daemon.wait().await;
            }
        }

        gen.cleanup_socket_dir();
        Ok(started.elapsed())
    }

    /// Immediate tray "Stop" action: tears down proxy and terminates the current
    /// daemon generation aggressively, guaranteed well under the 5s G-cua budget.
    pub async fn emergency_stop(&mut self) -> Result<Duration, HostError> {
        let started = Instant::now();
        let Some(mut gen) = self.current.take() else {
            return Ok(Duration::ZERO);
        };

        if let Some(mut mcp) = gen.mcp.take() {
            mcp.kill_now().await;
        }
        drop(gen.liveness_stdin.take());

        match tokio::time::timeout(HARD_STOP_GRACE, gen.daemon.wait()).await {
            Ok(_) => {}
            Err(_) => {
                let _ = gen.daemon.start_kill();
                let _ = gen.daemon.wait().await;
            }
        }

        gen.cleanup_socket_dir();
        Ok(started.elapsed())
    }

    /// Force-kill the daemon process (`SIGKILL`) to simulate an unexpected crash
    /// while leaving the MCP proxy unaware until its next/in-flight call fails.
    pub fn simulate_daemon_crash(&mut self) -> Option<u32> {
        let gen = self.current.as_mut()?;
        let pid = gen.descriptor.daemon_pid;
        let _ = gen.daemon.start_kill();
        Some(pid)
    }

    /// Discard the crashed/previous generation and start a fresh generation with
    /// a brand-new socket path and MCP proxy (never replaying in-flight calls).
    pub async fn restart_generation(&mut self) -> Result<GenerationDescriptor, HostError> {
        self.stop().await?;
        self.start().await
    }
}

impl Drop for EmbeddedDriverHost {
    fn drop(&mut self) {
        if let Some(mut gen) = self.current.take() {
            drop(gen.mcp.take());
            drop(gen.liveness_stdin.take());
            let _ = gen.daemon.start_kill();
            gen.cleanup_socket_dir();
        }
    }
}

/// Create a `0700` directory with a randomized name, ensuring the resulting
/// Unix socket path stays strictly below macOS's 104-byte `sun_path` limit.
fn create_private_socket_dir(host_pid: u32, rand_hex: &str) -> Result<(PathBuf, PathBuf), HostError> {
    let dir_name = format!("tb-{host_pid}-{rand_hex}");
    let temp_candidate = std::env::temp_dir().join(&dir_name);
    let sock_candidate = temp_candidate.join("d.sock");

    let (dir, sock) = if sock_candidate.to_string_lossy().len() < 96 {
        (temp_candidate, sock_candidate)
    } else {
        let fallback_dir = PathBuf::from("/tmp").join(&dir_name);
        let fallback_sock = fallback_dir.join("d.sock");
        (fallback_dir, fallback_sock)
    };

    let mut builder = fs::DirBuilder::new();
    builder.mode(0o700);
    builder.create(&dir).map_err(|e| {
        HostError::SocketDir(format!("create {} (0700): {e}", dir.display()))
    })?;
    // Explicitly enforce 0700 regardless of process umask.
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(|e| {
        HostError::SocketDir(format!("chmod 0700 {}: {e}", dir.display()))
    })?;

    Ok((dir, sock))
}

async fn wait_for_daemon_ready(
    daemon: &mut Child,
    socket_path: &Path,
    timeout: Duration,
) -> Result<DaemonMetadata, HostError> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = daemon.try_wait()? {
            return Err(HostError::ExitedBeforeReady(status.code()));
        }
        if Instant::now() >= deadline {
            return Err(HostError::StartupTimeout(timeout));
        }

        if let Ok(meta) = probe_daemon_metadata(socket_path).await {
            return Ok(meta);
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}

/// Send a single `{"method":"metadata"}` line over the private UDS socket.
pub async fn probe_daemon_metadata(socket_path: &Path) -> Result<DaemonMetadata, HostError> {
    let mut stream = UnixStream::connect(socket_path).await?;
    stream.write_all(b"{\"method\":\"metadata\"}\n").await?;
    stream.flush().await?;

    let mut line = String::new();
    let mut reader = BufReader::new(stream);
    let read = tokio::time::timeout(Duration::from_millis(500), reader.read_line(&mut line))
        .await
        .map_err(|_| HostError::Io(std::io::Error::new(std::io::ErrorKind::TimedOut, "metadata read timeout")))??;
    if read == 0 {
        return Err(HostError::MetadataMismatch("empty metadata response".into()));
    }

    let envelope: serde_json::Value = serde_json::from_str(line.trim()).map_err(|e| {
        HostError::MetadataMismatch(format!("invalid metadata JSON: {e}"))
    })?;

    let payload = envelope
        .get("result")
        .or_else(|| envelope.get("data"))
        .unwrap_or(&envelope);

    // Handle both nested `result` / `content` envelopes from daemon protocol.
    let meta_val = if payload.get("pid").is_some() {
        payload.clone()
    } else if let Some(text) = payload.as_str() {
        serde_json::from_str::<serde_json::Value>(text).map_err(|e| {
            HostError::MetadataMismatch(format!("invalid inner metadata JSON: {e}"))
        })?
    } else if let Some(ok_result) = envelope.get("ok") {
        if ok_result == &serde_json::Value::Bool(true) {
            if let Some(output) = envelope.get("output").and_then(|v| v.as_str()) {
                serde_json::from_str::<serde_json::Value>(output).map_err(|e| {
                    HostError::MetadataMismatch(format!("invalid output metadata JSON: {e}"))
                })?
            } else {
                return Err(HostError::MetadataMismatch(format!(
                    "unexpected daemon metadata envelope: {envelope}"
                )));
            }
        } else {
            return Err(HostError::MetadataMismatch(format!(
                "daemon metadata returned error: {envelope}"
            )));
        }
    } else {
        return Err(HostError::MetadataMismatch(format!(
            "unexpected daemon metadata envelope: {envelope}"
        )));
    };

    serde_json::from_value::<DaemonMetadata>(meta_val).map_err(|e| {
        HostError::MetadataMismatch(format!("decode DaemonMetadata: {e}; raw={envelope}"))
    })
}

/// Check whether a process with `pid` is currently alive on Unix (`kill(pid, 0)`).
pub fn is_pid_alive(pid: u32) -> bool {
    // Safety: POSIX kill(pid, 0) checks process existence without delivering a signal.
    let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
    if rc == 0 {
        return true;
    }
    let err = std::io::Error::last_os_error();
    err.raw_os_error() == Some(libc::EPERM)
}

/// Inspect directory and socket file permissions + owner UID.
pub fn inspect_socket_security(socket_dir: &Path, socket_path: &Path) -> std::io::Result<(u32, u32, u32, u32)> {
    let dir_meta = fs::symlink_metadata(socket_dir)?;
    let sock_meta = fs::symlink_metadata(socket_path)?;
    Ok((
        dir_meta.permissions().mode() & 0o777,
        sock_meta.permissions().mode() & 0o777,
        dir_meta.uid(),
        sock_meta.uid(),
    ))
}
