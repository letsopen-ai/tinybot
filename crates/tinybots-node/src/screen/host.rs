//! Embedded private `cua-driver` process host and generation supervisor.
//!
//! Modeled on the tested Gate `G-cua` macOS spike: spawns `cua-driver serve
//! --embedded` and `cua-driver mcp --embedded` directly from the tinybots
//! process with a strict environment allowlist, a private 0700 socket
//! directory, liveness pipe, per-generation self-check, and crash backoff.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use crate::permissions::cua::{CuaAvailability, CuaTool};
use crate::permissions::engine::PermissionEngine;
use crate::policy::LocalPolicy;

use super::mcp::{McpClient, McpError};
use super::permissions::{
    PermissionKind, PermissionRequester, PermissionsSnapshot, ScreenSupport,
    default_permission_requester,
};

/// Pinned upstream release tag validated by Gate `G-cua`.
pub const PINNED_CUA_TAG: &str = "cua-driver-rs-v0.77.1";
/// Exact upstream commit SHA for `PINNED_CUA_TAG`.
pub const PINNED_CUA_SHA: &str = "d1e7dc7e4111cf2eaab6a021a9e7ea72574e6558";
/// Driver version reported by the pinned `cua-driver` binary.
pub const PINNED_DRIVER_VERSION: &str = "0.77.1";
/// SHA-256 of the pinned `cua-driver.exe` inside the Windows x86_64 release
/// archive. The packaging script checks the archive against
/// `cua-driver.pin.windows.json` and the app self-check checks this file.
pub const PINNED_DRIVER_SHA256_WINDOWS_X86_64: &str =
    "87f39b2c08dae07ef3e4a228666942a90e96d7cb63ca5e884d4a1d1fece4aee8";
/// SHA-256 of the pinned `cua-driver` binary inside the Linux x86_64 release
/// archive, checked the same way as the Windows binary.
pub const PINNED_DRIVER_SHA256_LINUX_X86_64: &str =
    "0a9c197765e64aa378615270cd962d6c780055b2b3a2f37022b00626b8d8bd01";

/// Expected SHA-256 of the bundled driver for this build's platform, when a
/// pinned file digest is published for it. macOS keeps its existing release
/// archive check in `scripts/package-macos.mjs`.
pub const fn pinned_driver_sha256() -> Option<&'static str> {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        Some(PINNED_DRIVER_SHA256_WINDOWS_X86_64)
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        Some(PINNED_DRIVER_SHA256_LINUX_X86_64)
    }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64")
    )))]
    {
        None
    }
}

/// Environment variables the child may inherit. macOS is unchanged from the
/// G-cua spike. Windows and Linux need the few variables that name the desktop
/// session and the user's state folders; nothing else from the parent process
/// is passed on.
#[cfg(target_os = "macos")]
const ALLOWED_BASE_ENV: &[&str] = &[
    "PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE",
];

#[cfg(windows)]
const ALLOWED_BASE_ENV: &[&str] = &[
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
];

#[cfg(all(unix, not(target_os = "macos")))]
const ALLOWED_BASE_ENV: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "TMPDIR",
    "TMP",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "DISPLAY",
    "XAUTHORITY",
    "WAYLAND_DISPLAY",
    "XDG_SESSION_TYPE",
    "XDG_RUNTIME_DIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "DBUS_SESSION_BUS_ADDRESS",
];

#[cfg(not(any(target_os = "macos", windows, unix)))]
const ALLOWED_BASE_ENV: &[&str] = &["PATH", "HOME", "USER", "TMPDIR"];

const DEFAULT_STARTUP_TIMEOUT: Duration = Duration::from_secs(12);
const DEFAULT_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
const DEFAULT_RESTART_DELAY: Duration = Duration::from_millis(300);
const DEFAULT_CRASH_WINDOW: Duration = Duration::from_secs(10 * 60);
const DEFAULT_MAX_CRASHES: u32 = 3;
const SUPERVISOR_TICK: Duration = Duration::from_secs(1);

#[derive(Debug, Clone)]
pub struct ScreenHostConfig {
    /// Explicit `cua-driver` executable. When `None`, the binary next to the
    /// tinybots app is used.
    pub binary_path: Option<PathBuf>,
    /// Advisory host bundle identifier passed to the embedded driver.
    pub host_bundle_id: String,
    /// Optional isolated `CUA_DRIVER_RS_HOME` state directory.
    pub isolated_home_dir: Option<PathBuf>,
    /// The desktop-session check to use. `None` reads the platform check;
    /// tests inject `Supported` for their fake driver on a headless machine.
    pub screen_support: Option<ScreenSupport>,
    pub startup_timeout: Duration,
    pub shutdown_timeout: Duration,
    pub restart_delay: Duration,
    pub crash_window: Duration,
    pub max_crashes: u32,
}

impl ScreenHostConfig {
    pub fn new(binary_path: Option<PathBuf>, host_bundle_id: impl Into<String>) -> Self {
        Self {
            binary_path,
            host_bundle_id: host_bundle_id.into(),
            isolated_home_dir: None,
            screen_support: None,
            startup_timeout: DEFAULT_STARTUP_TIMEOUT,
            shutdown_timeout: DEFAULT_SHUTDOWN_TIMEOUT,
            restart_delay: DEFAULT_RESTART_DELAY,
            crash_window: DEFAULT_CRASH_WINDOW,
            max_crashes: DEFAULT_MAX_CRASHES,
        }
    }

    pub fn with_binary_path(mut self, path: impl Into<PathBuf>) -> Self {
        self.binary_path = Some(path.into());
        self
    }

    pub fn with_isolated_home_dir(mut self, path: impl Into<PathBuf>) -> Self {
        self.isolated_home_dir = Some(path.into());
        self
    }
}

impl Default for ScreenHostConfig {
    fn default() -> Self {
        Self::new(None, "ai.letsopen.tinybots")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenState {
    Off,
    Starting,
    Ready,
    NeedsPermission,
    /// This desktop session cannot host screen control at all (Wayland, no
    /// X11 display, a Windows session without a desktop). It is not a failure
    /// and it must not be shown as one: Files and Commands keep working, and
    /// the screen tools are not offered to the Hub.
    Unavailable {
        reason: String,
    },
    Failed {
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenStatus {
    pub state: ScreenState,
    pub permissions: PermissionsSnapshot,
    pub generation: Option<u64>,
}

impl ScreenStatus {
    pub fn is_ready(&self) -> bool {
        self.state == ScreenState::Ready
    }
}

fn granted(snapshot: &PermissionsSnapshot, kind: PermissionKind) -> bool {
    match kind {
        PermissionKind::Accessibility => snapshot.accessibility,
        PermissionKind::ScreenRecording => snapshot.screen_recording,
    }
}

struct HostInner {
    config: ScreenHostConfig,
    engine: Arc<PermissionEngine>,
    requester: Arc<dyn PermissionRequester>,
    status_tx: watch::Sender<ScreenStatus>,
    current: StdMutex<Option<Arc<Generation>>>,
    paused: AtomicBool,
    shutdown: AtomicBool,
    wake: Notify,
    cancel: Notify,
    restart_requested: AtomicBool,
    generation_seq: AtomicU64,
    image_dimension_tools: StdMutex<HashSet<String>>,
    supervisor: StdMutex<Option<JoinHandle<()>>>,
}

impl HostInner {
    fn status(&self) -> ScreenStatus {
        self.status_tx.borrow().clone()
    }

    fn set_status_if_changed(
        &self,
        state: ScreenState,
        permissions: PermissionsSnapshot,
        generation: Option<u64>,
    ) {
        let next = ScreenStatus {
            state,
            permissions,
            generation,
        };
        if *self.status_tx.borrow() != next {
            self.status_tx.send_replace(next);
        }
    }

    fn withdraw_tools(&self, generation: u64) {
        self.engine.set_cua_tools(generation, Vec::new());
    }

    fn current_clone(&self) -> Option<Arc<Generation>> {
        self.current.lock().ok().and_then(|guard| guard.clone())
    }

    fn take_current(&self) -> Option<Arc<Generation>> {
        self.current.lock().ok().and_then(|mut guard| guard.take())
    }

    fn take_current_if_seq(&self, seq: u64) -> Option<Arc<Generation>> {
        let mut guard = self.current.lock().ok()?;
        if guard.as_ref().map(|g| g.seq) == Some(seq) {
            guard.take()
        } else {
            None
        }
    }

    fn set_current(&self, generation: Arc<Generation>) {
        if let Ok(mut guard) = self.current.lock() {
            *guard = Some(generation);
        }
    }

    fn screen_enabled(&self) -> bool {
        self.engine.settings_state().settings.screen.enabled
    }

    fn should_run(&self) -> bool {
        !self.shutdown.load(Ordering::SeqCst)
            && !self.paused.load(Ordering::SeqCst)
            && self.screen_enabled()
    }

    fn request_restart(&self) {
        self.restart_requested.store(true, Ordering::SeqCst);
        self.wake.notify_one();
    }

    fn next_generation(&self) -> u64 {
        self.generation_seq.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn set_image_dimension_tools(&self, tools: HashSet<String>) {
        if let Ok(mut guard) = self.image_dimension_tools.lock() {
            *guard = tools;
        }
    }

    fn tool_accepts_max_image_dimension(&self, tool_name: &str) -> bool {
        self.image_dimension_tools
            .lock()
            .map(|guard| guard.contains(tool_name))
            .unwrap_or(false)
    }
}

/// Shared handle to the embedded `cua-driver` host. The tray watches `watch()`
/// and calls `set_paused`, `stop_now`, and the permission request hooks.
pub struct ScreenHost {
    inner: Arc<HostInner>,
}

impl ScreenHost {
    /// Creates the host. It starts no child process until `start()` is called
    /// and Screen is on and not paused.
    pub fn new(engine: Arc<PermissionEngine>, config: ScreenHostConfig) -> Arc<Self> {
        Self::with_permission_requester(engine, config, default_permission_requester())
    }

    pub fn with_permission_requester(
        engine: Arc<PermissionEngine>,
        config: ScreenHostConfig,
        requester: Arc<dyn PermissionRequester>,
    ) -> Arc<Self> {
        let permissions = requester.snapshot();
        let (status_tx, _rx) = watch::channel(ScreenStatus {
            state: ScreenState::Off,
            permissions,
            generation: None,
        });
        Arc::new(Self {
            inner: Arc::new(HostInner {
                config,
                engine,
                requester,
                status_tx,
                current: StdMutex::new(None),
                paused: AtomicBool::new(false),
                shutdown: AtomicBool::new(false),
                wake: Notify::new(),
                cancel: Notify::new(),
                restart_requested: AtomicBool::new(false),
                generation_seq: AtomicU64::new(0),
                image_dimension_tools: StdMutex::new(HashSet::new()),
                supervisor: StdMutex::new(None),
            }),
        })
    }

    /// Starts the background supervisor. Idempotent. Must be called inside a
    /// Tokio runtime; #18 calls it during app start-up.
    pub fn start(self: &Arc<Self>) {
        let Ok(mut guard) = self.inner.supervisor.lock() else {
            return;
        };
        if guard.is_some() {
            return;
        }
        self.inner.shutdown.store(false, Ordering::SeqCst);
        let inner = Arc::clone(&self.inner);
        let handle = tokio::spawn(async move {
            run_supervisor(inner).await;
        });
        *guard = Some(handle);
    }

    pub fn status(&self) -> ScreenStatus {
        self.inner.status()
    }

    /// Watch the tray-facing status: off, starting, ready, needs permission, or
    /// failed with a reason.
    pub fn watch(&self) -> watch::Receiver<ScreenStatus> {
        self.inner.status_tx.subscribe()
    }

    pub fn is_paused(&self) -> bool {
        self.inner.paused.load(Ordering::SeqCst)
    }

    /// Whether the background supervisor is still running (started and not shut down).
    pub fn is_started(&self) -> bool {
        self.inner
            .supervisor
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    pub fn set_paused(&self, paused: bool) {
        self.inner.paused.store(paused, Ordering::SeqCst);
        if paused {
            self.inner.cancel.notify_one();
        }
        self.inner.wake.notify_one();
    }

    /// Tray "Stop": pause and kill the current generation at once. Screen tools
    /// are withdrawn immediately. Resume with `set_paused(false)`.
    pub fn stop_now(&self) {
        self.inner.paused.store(true, Ordering::SeqCst);
        self.inner.cancel.notify_one();
        self.inner.wake.notify_one();
        if let Some(generation) = self.inner.take_current() {
            self.inner.withdraw_tools(generation.seq);
            generation.stop_now();
        }
        let permissions = self.inner.status().permissions;
        self.inner
            .set_status_if_changed(ScreenState::Off, permissions, None);
    }

    /// Stops the supervisor and all children. Safe to call on app exit.
    pub async fn shutdown(&self) {
        self.inner.shutdown.store(true, Ordering::SeqCst);
        self.inner.cancel.notify_one();
        self.inner.wake.notify_one();
        let handle = self
            .inner
            .supervisor
            .lock()
            .ok()
            .and_then(|mut guard| guard.take());
        if let Some(handle) = handle {
            let _ = handle.await;
        } else if let Some(generation) = self.inner.take_current() {
            self.inner.withdraw_tools(generation.seq);
            generation.stop_now();
        }
    }

    pub(crate) fn tool_accepts_max_image_dimension(&self, tool_name: &str) -> bool {
        self.inner.tool_accepts_max_image_dimension(tool_name)
    }

    /// Current platform permission state without prompting.
    pub fn platform_permissions(&self) -> PermissionsSnapshot {
        self.inner.requester.snapshot()
    }

    /// Plain reason why the configured driver binary cannot be found, if any.
    /// This does not spawn the daemon or prompt for permissions.
    pub fn driver_error(&self) -> Option<String> {
        resolve_binary(&self.inner.config).err()
    }

    /// Explicit tray request for Accessibility. Never called during start-up.
    /// An already granted permission only refreshes; otherwise this asks macOS
    /// once and opens the matching System Settings page.
    pub fn request_accessibility(&self) -> Result<PermissionsSnapshot, String> {
        self.request_permission(PermissionKind::Accessibility)
    }

    /// Explicit tray request for Screen Recording. Never called during start-up.
    /// An already granted permission only refreshes; otherwise this asks macOS
    /// once and opens the matching System Settings page.
    pub fn request_screen_recording(&self) -> Result<PermissionsSnapshot, String> {
        self.request_permission(PermissionKind::ScreenRecording)
    }

    /// Explicit tray request for both macOS permissions. Accessibility comes
    /// first so the two Allow buttons still lead one at a time.
    pub fn request_permissions(&self) -> Result<PermissionsSnapshot, String> {
        let _ = self.request_permission(PermissionKind::Accessibility)?;
        self.request_permission(PermissionKind::ScreenRecording)
    }

    fn request_permission(&self, kind: PermissionKind) -> Result<PermissionsSnapshot, String> {
        let current = self.inner.requester.snapshot();
        if granted(&current, kind) {
            return Ok(self.refresh_permissions());
        }
        let requested = match kind {
            PermissionKind::Accessibility => self.inner.requester.request_accessibility(),
            PermissionKind::ScreenRecording => self.inner.requester.request_screen_recording(),
        };
        self.maybe_restart_after_grant(requested);
        if !granted(&requested, kind) {
            self.inner.requester.open_permission_settings(kind)?;
        }
        Ok(requested)
    }

    /// Opens System Settings at Privacy & Security > Full Disk Access.
    pub fn open_full_disk_access_settings(&self) -> Result<(), String> {
        self.inner.requester.open_full_disk_access_settings()
    }

    /// Reopens the app so macOS can apply a permission change that needs a
    /// fresh process.
    pub fn reopen_app(&self) -> Result<(), String> {
        self.inner.requester.reopen_app()
    }

    /// Tray calls this after the owner grants permissions in System Settings:
    /// re-reads the platform state and restarts the daemon generation when all
    /// required macOS permissions are now granted.
    pub fn refresh_permissions(&self) -> PermissionsSnapshot {
        let snapshot = self.inner.requester.snapshot();
        let status = self.inner.status();
        if matches!(status.state, ScreenState::NeedsPermission) && snapshot.all_granted() {
            self.inner.request_restart();
        } else if !snapshot.all_granted()
            && matches!(status.state, ScreenState::NeedsPermission)
            && status.permissions != snapshot
        {
            self.inner.set_status_if_changed(
                ScreenState::NeedsPermission,
                snapshot,
                status.generation,
            );
        }
        snapshot
    }

    fn maybe_restart_after_grant(&self, snapshot: PermissionsSnapshot) {
        if snapshot.all_granted() {
            let state = self.inner.status().state;
            if matches!(state, ScreenState::NeedsPermission | ScreenState::Starting) {
                self.inner.request_restart();
            }
        }
    }

    pub(crate) fn generation_for_call(&self) -> Result<Arc<Generation>, String> {
        let status = self.status();
        match &status.state {
            ScreenState::Ready => {}
            ScreenState::Starting => {
                return Err("cua-driver is starting or restarting; retry shortly".into());
            }
            ScreenState::NeedsPermission => {
                let missing: Vec<String> = status
                    .permissions
                    .missing()
                    .into_iter()
                    .map(|kind| kind.to_string())
                    .collect();
                return Err(format!(
                    "cua-driver needs permission: {}",
                    missing.join(", ")
                ));
            }
            ScreenState::Off => return Err("screen is off or paused".into()),
            ScreenState::Unavailable { reason } => {
                return Err(format!("screen control is unavailable: {reason}"));
            }
            ScreenState::Failed { reason } => {
                return Err(format!("cua-driver is unavailable: {reason}"));
            }
        }
        match self.inner.current_clone() {
            Some(generation) if generation.is_alive() && !generation.mcp.is_closed() => {
                Ok(generation)
            }
            _ => Err("cua-driver is restarting; retry shortly".into()),
        }
    }
}

impl Drop for ScreenHost {
    fn drop(&mut self) {
        self.inner.shutdown.store(true, Ordering::SeqCst);
        self.inner.cancel.notify_one();
        self.inner.wake.notify_one();
        if let Some(generation) = self.inner.take_current() {
            self.inner.withdraw_tools(generation.seq);
            generation.stop_now();
        }
        if let Some(handle) = self
            .inner
            .supervisor
            .lock()
            .ok()
            .and_then(|mut guard| guard.take())
        {
            handle.abort();
        }
    }
}

enum DaemonControl {
    Graceful {
        timeout: Duration,
        done: oneshot::Sender<()>,
    },
    KillNow,
}

async fn monitor_daemon(
    mut child: Child,
    mut liveness_stdin: Option<ChildStdin>,
    exited_tx: watch::Sender<bool>,
    mut control_rx: mpsc::UnboundedReceiver<DaemonControl>,
) {
    tokio::select! {
        _ = child.wait() => {}
        command = control_rx.recv() => match command {
            Some(DaemonControl::KillNow) => {
                drop(liveness_stdin.take());
                let _ = child.start_kill();
                let _ = child.wait().await;
            }
            Some(DaemonControl::Graceful { timeout, done }) => {
                drop(liveness_stdin.take());
                if tokio::time::timeout(timeout, child.wait()).await.is_err() {
                    let _ = child.start_kill();
                    let _ = child.wait().await;
                }
                let _ = done.send(());
            }
            None => {
                drop(liveness_stdin.take());
                let _ = child.start_kill();
                let _ = child.wait().await;
            }
        }
    }
    drop(liveness_stdin.take());
    exited_tx.send_replace(true);
}

pub(crate) struct Generation {
    pub(crate) seq: u64,
    pub(crate) mcp: Arc<McpClient>,
    daemon_control: mpsc::UnboundedSender<DaemonControl>,
    daemon_exited: watch::Receiver<bool>,
    socket_dir: Option<PathBuf>,
    socket_path: PathBuf,
    cleaned: AtomicBool,
}

impl Generation {
    fn is_alive(&self) -> bool {
        if self.mcp.is_closed() {
            return false;
        }
        !*self.daemon_exited.borrow()
    }

    async fn wait_daemon_exited(&self) {
        let mut rx = self.daemon_exited.clone();
        if *rx.borrow_and_update() {
            return;
        }
        while rx.changed().await.is_ok() {
            if *rx.borrow_and_update() {
                return;
            }
        }
    }

    fn cleanup_socket(&self) {
        if self.cleaned.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(dir) = &self.socket_dir {
            let _ = fs::remove_dir_all(dir);
        } else {
            let _ = fs::remove_file(&self.socket_path);
        }
    }

    /// Orderly stop: close the MCP proxy first, then close the liveness pipe
    /// and wait briefly for the daemon before killing it.
    async fn shutdown(&self, timeout: Duration) {
        self.mcp.shutdown().await;
        let (done_tx, done_rx) = oneshot::channel();
        if self
            .daemon_control
            .send(DaemonControl::Graceful {
                timeout,
                done: done_tx,
            })
            .is_ok()
        {
            let _ = tokio::time::timeout(timeout + Duration::from_secs(1), done_rx).await;
        }
        self.cleanup_socket();
    }

    /// Immediate stop for tray Stop and crash cleanup.
    fn stop_now(&self) {
        self.mcp.kill_now();
        let _ = self.daemon_control.send(DaemonControl::KillNow);
        self.cleanup_socket();
    }
}

impl Drop for Generation {
    fn drop(&mut self) {
        self.stop_now();
    }
}

struct SocketDirGuard {
    dir: Option<PathBuf>,
}

impl SocketDirGuard {
    fn disarm(&mut self) -> Option<PathBuf> {
        self.dir.take()
    }
}

impl Drop for SocketDirGuard {
    fn drop(&mut self) {
        if let Some(dir) = self.dir.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

async fn run_supervisor(inner: Arc<HostInner>) {
    let mut policy_rx = inner.engine.subscribe();
    let _ = policy_rx.borrow_and_update();
    let mut watch_open = true;
    let mut crash_times: VecDeque<Instant> = VecDeque::new();
    let mut restart_at: Option<Instant> = None;
    let mut fuse_reason: Option<String> = None;

    loop {
        if inner.shutdown.load(Ordering::SeqCst) {
            let mut transitioned = false;
            if let Some(generation) = inner.take_current() {
                inner.withdraw_tools(generation.seq);
                generation.shutdown(inner.config.shutdown_timeout).await;
                transitioned = true;
            }
            if transitioned || !matches!(inner.status().state, ScreenState::Off) {
                let permissions = inner.requester.snapshot();
                inner.set_status_if_changed(ScreenState::Off, permissions, None);
            }
            break;
        }

        if !inner.should_run() {
            let mut transitioned = false;
            if let Some(generation) = inner.take_current() {
                inner.withdraw_tools(generation.seq);
                generation.shutdown(inner.config.shutdown_timeout).await;
                transitioned = true;
            }
            crash_times.clear();
            restart_at = None;
            fuse_reason = None;
            inner.restart_requested.store(false, Ordering::SeqCst);
            if transitioned || !matches!(inner.status().state, ScreenState::Off) {
                let permissions = inner.requester.snapshot();
                inner.set_status_if_changed(ScreenState::Off, permissions, None);
            }
            wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
            continue;
        }

        // Windows and Linux have no per-app screen permission, but screen
        // control is only offered when this session can host the driver. Say
        // so plainly and keep Files and Commands working. Tests inject
        // `Supported` for their fake driver on a headless machine.
        let support = inner
            .config
            .screen_support
            .clone()
            .unwrap_or_else(crate::screen::screen_support);
        if let ScreenSupport::Unavailable(reason) = support {
            let permissions = inner.requester.snapshot();
            let current = inner.status();
            let already =
                matches!(&current.state, ScreenState::Unavailable { reason: r } if r == &reason);
            if !already {
                // A session can become unavailable while a generation is
                // already running (for example an RDP session that drops).
                // Stop it and take the screen tools away from the Hub.
                if let Some(generation) = inner.take_current() {
                    inner.withdraw_tools(generation.seq);
                    generation.stop_now();
                }
                let seq = inner.next_generation();
                inner.engine.set_cua_tools(seq, Vec::new());
                inner.set_status_if_changed(ScreenState::Unavailable { reason }, permissions, None);
            }
            wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
            continue;
        }

        if inner.restart_requested.swap(false, Ordering::SeqCst) {
            if let Some(generation) = inner.take_current() {
                inner.withdraw_tools(generation.seq);
                generation.shutdown(inner.config.shutdown_timeout).await;
            }
            restart_at = Some(Instant::now());
        }

        if let Some(generation) = inner.current_clone() {
            if generation.is_alive() && !generation.mcp.is_closed() {
                wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
                continue;
            }
            // Only the supervisor that still owns the slot counts this as a crash.
            if let Some(generation) = inner.take_current_if_seq(generation.seq) {
                inner.withdraw_tools(generation.seq);
                generation.stop_now();
                let now = Instant::now();
                record_failure(&inner, &mut crash_times, now);
                if crash_times.len() as u32 >= inner.config.max_crashes {
                    let reason = crash_limit_reason(&inner, &crash_times);
                    fuse_reason = Some(reason.clone());
                    restart_at = None;
                    let permissions = inner.requester.snapshot();
                    inner.set_status_if_changed(ScreenState::Failed { reason }, permissions, None);
                } else {
                    restart_at = Some(now + inner.config.restart_delay);
                    let permissions = inner.requester.snapshot();
                    inner.set_status_if_changed(
                        ScreenState::Failed {
                            reason: "cua-driver exited unexpectedly; restarting".into(),
                        },
                        permissions,
                        None,
                    );
                }
            }
            wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
            continue;
        }

        if let Some(reason) = &fuse_reason {
            let current = inner.status();
            let already =
                matches!(&current.state, ScreenState::Failed { reason: r } if r == reason);
            if !already {
                let permissions = inner.requester.snapshot();
                inner.set_status_if_changed(
                    ScreenState::Failed {
                        reason: reason.clone(),
                    },
                    permissions,
                    None,
                );
            }
            wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
            continue;
        }

        if let Some(deadline) = restart_at {
            if Instant::now() < deadline {
                wait_for_event_until(&inner, &mut policy_rx, &mut watch_open, deadline).await;
                continue;
            }
            restart_at = None;
        }

        let binary = match resolve_binary(&inner.config) {
            Ok(path) => path,
            Err(reason) => {
                fuse_reason = Some(reason.clone());
                let permissions = inner.requester.snapshot();
                inner.set_status_if_changed(ScreenState::Failed { reason }, permissions, None);
                wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
                continue;
            }
        };

        if !matches!(inner.status().state, ScreenState::Starting) {
            let permissions = inner.requester.snapshot();
            inner.set_status_if_changed(ScreenState::Starting, permissions, None);
        }
        let seq = inner.next_generation();

        let mut start_fut = Box::pin(start_generation(&inner, &binary, seq));
        let outcome = loop {
            tokio::select! {
                result = &mut start_fut => break Some(result),
                _ = inner.cancel.notified() => {
                    if !inner.should_run() {
                        break None;
                    }
                }
                changed = policy_rx.changed(), if watch_open => {
                    if changed.is_err() {
                        watch_open = false;
                    } else {
                        let _ = policy_rx.borrow_and_update();
                    }
                    if !inner.should_run() {
                        break None;
                    }
                }
                _ = tokio::time::sleep(SUPERVISOR_TICK) => {
                    if !inner.should_run() {
                        break None;
                    }
                }
            }
        };

        let Some(outcome) = outcome else {
            if !matches!(inner.status().state, ScreenState::Off) {
                let permissions = inner.requester.snapshot();
                inner.set_status_if_changed(ScreenState::Off, permissions, None);
            }
            wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
            continue;
        };

        match outcome {
            Ok(StartOutcome::Ready {
                generation,
                tools,
                permissions,
            }) => {
                inner.set_image_dimension_tools(image_dimension_tools(&tools));
                inner.set_current(Arc::clone(&generation));
                inner.engine.set_cua_tools(seq, tools);
                inner.set_status_if_changed(ScreenState::Ready, permissions, Some(seq));
                spawn_generation_watcher(Arc::clone(&inner), generation);
                wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
            }
            Ok(StartOutcome::NeedsPermission {
                generation,
                permissions,
            }) => {
                inner.set_image_dimension_tools(HashSet::new());
                inner.set_current(Arc::clone(&generation));
                inner.engine.set_cua_tools(seq, Vec::new());
                inner.set_status_if_changed(ScreenState::NeedsPermission, permissions, Some(seq));
                spawn_generation_watcher(Arc::clone(&inner), generation);
                wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
            }
            Err(err) => {
                let now = Instant::now();
                record_failure(&inner, &mut crash_times, now);
                if crash_times.len() as u32 >= inner.config.max_crashes {
                    let reason = format!(
                        "{} (last error: {err})",
                        crash_limit_reason(&inner, &crash_times)
                    );
                    fuse_reason = Some(reason.clone());
                    restart_at = None;
                    let permissions = inner.requester.snapshot();
                    inner.set_status_if_changed(ScreenState::Failed { reason }, permissions, None);
                } else {
                    restart_at = Some(now + inner.config.restart_delay);
                    let permissions = inner.requester.snapshot();
                    inner.set_status_if_changed(
                        ScreenState::Failed {
                            reason: format!("cua-driver failed to start: {err}"),
                        },
                        permissions,
                        None,
                    );
                }
                wait_for_event(&inner, &mut policy_rx, &mut watch_open).await;
            }
        }
    }

    if let Some(generation) = inner.take_current() {
        inner.withdraw_tools(generation.seq);
        generation.stop_now();
    }
}

fn image_dimension_tools(tools: &[CuaTool]) -> HashSet<String> {
    tools
        .iter()
        .filter(|tool| {
            tool.input_schema
                .get("properties")
                .and_then(Value::as_object)
                .is_some_and(|properties| properties.contains_key("max_image_dimension"))
        })
        .map(|tool| tool.name.clone())
        .collect()
}

fn record_failure(inner: &HostInner, crash_times: &mut VecDeque<Instant>, now: Instant) {
    crash_times.push_back(now);
    while let Some(front) = crash_times.front() {
        if now.duration_since(*front) > inner.config.crash_window {
            crash_times.pop_front();
        } else {
            break;
        }
    }
}

fn crash_limit_reason(inner: &HostInner, crash_times: &VecDeque<Instant>) -> String {
    let window = if inner.config.crash_window.as_secs().is_multiple_of(60) {
        format!("{} minutes", inner.config.crash_window.as_secs() / 60)
    } else {
        format!("{} seconds", inner.config.crash_window.as_secs())
    };
    format!(
        "cua-driver crashed {} times within {} ({} observed); screen tools were withdrawn",
        crash_times.len(),
        window,
        crash_times.len()
    )
}

fn spawn_generation_watcher(inner: Arc<HostInner>, generation: Arc<Generation>) {
    tokio::spawn(async move {
        tokio::select! {
            _ = generation.wait_daemon_exited() => {}
            _ = generation.mcp.wait_closed() => {}
        }
        let is_current = inner
            .current
            .lock()
            .ok()
            .map(|guard| guard.as_ref().map(|g| g.seq) == Some(generation.seq))
            .unwrap_or(false);
        if !is_current {
            return;
        }
        inner.withdraw_tools(generation.seq);
        inner.wake.notify_one();
    });
}

async fn wait_for_event(
    inner: &HostInner,
    policy_rx: &mut watch::Receiver<u64>,
    watch_open: &mut bool,
) {
    tokio::select! {
        _ = inner.wake.notified() => {}
        changed = policy_rx.changed(), if *watch_open => {
            if changed.is_err() {
                *watch_open = false;
            } else {
                let _ = policy_rx.borrow_and_update();
            }
        }
        _ = tokio::time::sleep(SUPERVISOR_TICK) => {}
    }
}

async fn wait_for_event_until(
    inner: &HostInner,
    policy_rx: &mut watch::Receiver<u64>,
    watch_open: &mut bool,
    deadline: Instant,
) {
    let sleep = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline));
    tokio::pin!(sleep);
    tokio::select! {
        _ = inner.wake.notified() => {}
        changed = policy_rx.changed(), if *watch_open => {
            if changed.is_err() {
                *watch_open = false;
            } else {
                let _ = policy_rx.borrow_and_update();
            }
        }
        _ = &mut sleep => {}
    }
}

enum StartOutcome {
    Ready {
        generation: Arc<Generation>,
        tools: Vec<CuaTool>,
        permissions: PermissionsSnapshot,
    },
    NeedsPermission {
        generation: Arc<Generation>,
        permissions: PermissionsSnapshot,
    },
}

struct SelfCheck {
    tools: Vec<CuaTool>,
    permissions: PermissionsSnapshot,
}

#[derive(Debug, Clone, Deserialize)]
struct DaemonMetadata {
    pid: u32,
    embedded: bool,
    #[serde(default)]
    driver_version: String,
}

fn resolve_binary(config: &ScreenHostConfig) -> Result<PathBuf, String> {
    if let Some(explicit) = &config.binary_path {
        if explicit.is_file() {
            return Ok(explicit.clone());
        }
        return Err(format!(
            "cua-driver binary not found at explicit path {}",
            explicit.display()
        ));
    }
    let exe = std::env::current_exe()
        .map_err(|err| format!("could not locate the tinybots executable: {err}"))?;
    let exe_dir = exe
        .parent()
        .ok_or_else(|| "tinybots executable has no parent directory".to_string())?;
    let binary_name = if cfg!(windows) {
        "cua-driver.exe"
    } else {
        "cua-driver"
    };
    let mut candidates = Vec::new();
    if let Some(contents_dir) = exe_dir.parent() {
        candidates.push(contents_dir.join("Helpers").join(binary_name));
    }
    candidates.push(exe_dir.join(binary_name));
    for candidate in &candidates {
        if candidate.is_file() {
            return Ok(candidate.clone());
        }
    }
    let looked_for: Vec<String> = candidates
        .iter()
        .map(|path| path.display().to_string())
        .collect();
    Err(format!(
        "cua-driver binary not found next to the app (looked for {}); pass an explicit path",
        looked_for.join(", ")
    ))
}

/// Resolves the driver bundled next to this app without spawning it. Used by
/// the `--self-check` diagnostic to verify the packaged file.
pub fn bundled_driver_path() -> Result<PathBuf, String> {
    resolve_binary(&ScreenHostConfig::default())
}

fn build_child_env(config: &ScreenHostConfig, host_pid: u32) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    for key in ALLOWED_BASE_ENV {
        if let Ok(value) = std::env::var(key) {
            env.insert((*key).to_string(), value);
        }
    }
    env.insert("CUA_DRIVER_EMBEDDED".into(), "1".into());
    env.insert(
        "CUA_DRIVER_HOST_BUNDLE_ID".into(),
        config.host_bundle_id.clone(),
    );
    env.insert("CUA_DRIVER_EMBEDDED_HOST_PID".into(), host_pid.to_string());
    env.insert("CUA_DRIVER_PERMISSION_MODE".into(), "standard".into());
    env.insert("CUA_DRIVER_DISABLE_SCREENCAPTURE".into(), "1".into());
    env.insert("DO_NOT_TRACK".into(), "1".into());
    env.insert("CUA_DRIVER_RS_TELEMETRY_ENABLED".into(), "0".into());
    env.insert("CUA_TELEMETRY_ENABLED".into(), "0".into());
    env.insert("CUA_TELEMETRY".into(), "0".into());
    env.insert("CUA_DRIVER_RS_UPDATE_CHECK".into(), "0".into());
    if let Some(home) = &config.isolated_home_dir {
        env.insert(
            "CUA_DRIVER_RS_HOME".into(),
            home.to_string_lossy().into_owned(),
        );
    }
    env
}

async fn start_generation(
    inner: &Arc<HostInner>,
    binary: &Path,
    seq: u64,
) -> Result<StartOutcome, String> {
    if inner.config.host_bundle_id.trim().is_empty() {
        return Err("host_bundle_id must not be empty".into());
    }
    let host_pid = std::process::id();
    let (socket_dir, socket_path) = create_private_socket(host_pid)?;
    let mut socket_guard = SocketDirGuard { dir: socket_dir };
    let child_env = build_child_env(&inner.config, host_pid);
    let socket_arg = socket_path.to_string_lossy().into_owned();

    let mut daemon_cmd = Command::new(binary);
    daemon_cmd
        .arg("serve")
        .arg("--embedded")
        .arg("--parent-liveness-stdio")
        .arg("--no-permissions-gate")
        .arg("--no-automation-prompts")
        .arg("--socket")
        .arg(&socket_arg)
        .arg("--host-bundle-id")
        .arg(&inner.config.host_bundle_id)
        .arg("--permission-mode")
        .arg("standard")
        .env_clear()
        .envs(&child_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut daemon = daemon_cmd
        .spawn()
        .map_err(|err| format!("failed to spawn cua-driver serve --embedded: {err}"))?;
    let daemon_pid = daemon
        .id()
        .ok_or_else(|| "spawned cua-driver daemon has no process id".to_string())?;
    let mut liveness_stdin = daemon.stdin.take();
    if let Some(stderr) = daemon.stderr.take() {
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(_)) = lines.next_line().await {}
        });
    }

    let metadata = match wait_for_daemon_ready(
        &mut daemon,
        &socket_path,
        inner.config.startup_timeout,
    )
    .await
    {
        Ok(metadata) => metadata,
        Err(err) => {
            cleanup_failed_daemon(&mut daemon, &mut liveness_stdin).await;
            return Err(err);
        }
    };

    if let Err(err) = validate_daemon(&metadata, daemon_pid, &socket_path, &mut socket_guard) {
        cleanup_failed_daemon(&mut daemon, &mut liveness_stdin).await;
        return Err(err);
    }

    let mcp = match McpClient::spawn(
        binary,
        &socket_path,
        &inner.config.host_bundle_id,
        &child_env,
    )
    .await
    {
        Ok(client) => client,
        Err(err) => {
            cleanup_failed_daemon(&mut daemon, &mut liveness_stdin).await;
            return Err(format!("failed to spawn cua-driver mcp --embedded: {err}"));
        }
    };

    let check = match run_self_check(&mcp, seq, host_pid, inner.config.startup_timeout).await {
        Ok(check) => check,
        Err(err) => {
            mcp.kill_now();
            cleanup_failed_daemon(&mut daemon, &mut liveness_stdin).await;
            return Err(err);
        }
    };

    let (exited_tx, daemon_exited) = watch::channel(false);
    let (daemon_control, control_rx) = mpsc::unbounded_channel();
    tokio::spawn(monitor_daemon(
        daemon,
        liveness_stdin.take(),
        exited_tx,
        control_rx,
    ));
    let socket_dir = socket_guard.disarm();
    let generation = Arc::new(Generation {
        seq,
        mcp,
        daemon_control,
        daemon_exited,
        socket_dir,
        socket_path,
        cleaned: AtomicBool::new(false),
    });

    if check.permissions.all_granted() {
        Ok(StartOutcome::Ready {
            generation,
            tools: check.tools,
            permissions: check.permissions,
        })
    } else {
        Ok(StartOutcome::NeedsPermission {
            generation,
            permissions: check.permissions,
        })
    }
}

fn validate_daemon(
    metadata: &DaemonMetadata,
    daemon_pid: u32,
    socket_path: &Path,
    socket_guard: &mut SocketDirGuard,
) -> Result<(), String> {
    if metadata.pid != daemon_pid {
        return Err(format!(
            "daemon metadata pid {} does not match spawned pid {}",
            metadata.pid, daemon_pid
        ));
    }
    if !metadata.embedded {
        return Err("daemon metadata did not confirm embedded=true".into());
    }
    if metadata.driver_version != PINNED_DRIVER_VERSION {
        return Err(format!(
            "cua-driver version {} does not match pinned version {} ({PINNED_CUA_TAG})",
            metadata.driver_version, PINNED_DRIVER_VERSION
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{FileTypeExt, PermissionsExt};
        let dir = socket_guard
            .dir
            .as_ref()
            .ok_or_else(|| "missing private socket directory".to_string())?;
        let dir_meta = fs::symlink_metadata(dir)
            .map_err(|err| format!("could not inspect socket directory: {err}"))?;
        let dir_mode = dir_meta.permissions().mode() & 0o777;
        if dir_mode != 0o700 {
            return Err(format!(
                "socket directory mode is {dir_mode:o}, expected 700"
            ));
        }
        let sock_meta = fs::symlink_metadata(socket_path)
            .map_err(|err| format!("could not inspect daemon socket: {err}"))?;
        let sock_mode = sock_meta.permissions().mode() & 0o777;
        if !sock_meta.file_type().is_socket() || sock_mode != 0o600 {
            return Err(format!(
                "daemon socket mode is {sock_mode:o} (socket={}), expected 600 socket",
                sock_meta.file_type().is_socket()
            ));
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (socket_path, socket_guard);
    }
    Ok(())
}

fn create_private_socket(host_pid: u32) -> Result<(Option<PathBuf>, PathBuf), String> {
    let random = rand::random::<u64>();
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        let dir_name = format!("tb-{host_pid}-{random:016x}");
        let candidate = std::env::temp_dir().join(&dir_name);
        let candidate_socket = candidate.join("d.sock");
        let (dir, socket) = if candidate_socket.to_string_lossy().len() < 96 {
            (candidate, candidate_socket)
        } else {
            let fallback = PathBuf::from("/tmp").join(&dir_name);
            let fallback_socket = fallback.join("d.sock");
            (fallback, fallback_socket)
        };
        let mut builder = fs::DirBuilder::new();
        builder.mode(0o700);
        builder
            .create(&dir)
            .map_err(|err| format!("could not create private socket directory: {err}"))?;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))
            .map_err(|err| format!("could not set private socket directory mode: {err}"))?;
        Ok((Some(dir), socket))
    }
    #[cfg(windows)]
    {
        let pipe = format!(r"\\.\pipe\tinybots-cua-{host_pid}-{random:016x}");
        Ok((None, PathBuf::from(pipe)))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let dir = std::env::temp_dir().join(format!("tb-{host_pid}-{random:016x}"));
        fs::create_dir_all(&dir)
            .map_err(|err| format!("could not create private socket directory: {err}"))?;
        let socket = dir.join("d.sock");
        Ok((Some(dir), socket))
    }
}

async fn cleanup_failed_daemon(daemon: &mut Child, liveness_stdin: &mut Option<ChildStdin>) {
    drop(liveness_stdin.take());
    let _ = daemon.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(1), daemon.wait()).await;
}

async fn wait_for_daemon_ready(
    daemon: &mut Child,
    socket_path: &Path,
    timeout: Duration,
) -> Result<DaemonMetadata, String> {
    let deadline = Instant::now() + timeout;
    loop {
        match daemon.try_wait() {
            Ok(Some(status)) => {
                return Err(format!(
                    "cua-driver daemon exited before becoming ready (code={:?})",
                    status.code()
                ));
            }
            Ok(None) => {}
            Err(err) => return Err(format!("could not check daemon process: {err}")),
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "cua-driver daemon did not become ready within {timeout:?}"
            ));
        }
        if let Ok(metadata) = probe_daemon_metadata(socket_path).await {
            return Ok(metadata);
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}

async fn probe_daemon_metadata(socket_path: &Path) -> Result<DaemonMetadata, String> {
    #[cfg(unix)]
    {
        let stream = tokio::time::timeout(
            Duration::from_millis(500),
            tokio::net::UnixStream::connect(socket_path),
        )
        .await
        .map_err(|_| "metadata connect timeout".to_string())?
        .map_err(|err| err.to_string())?;
        probe_metadata_stream(stream).await
    }
    #[cfg(windows)]
    {
        // `ClientOptions::open` is synchronous on Windows (a named pipe is a
        // file handle), so only waiting for the metadata response needs a
        // deadline.
        let stream = tokio::net::windows::named_pipe::ClientOptions::new()
            .open(socket_path)
            .map_err(|err| err.to_string())?;
        probe_metadata_stream(stream).await
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = socket_path;
        Err("daemon metadata probing is unsupported on this platform".into())
    }
}

async fn probe_metadata_stream<S>(mut stream: S) -> Result<DaemonMetadata, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    tokio::time::timeout(Duration::from_millis(500), async {
        stream
            .write_all(b"{\"method\":\"metadata\"}\n")
            .await
            .map_err(|err| format!("metadata write failed: {err}"))?;
        stream
            .flush()
            .await
            .map_err(|err| format!("metadata flush failed: {err}"))?;
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        let read = reader
            .read_line(&mut line)
            .await
            .map_err(|err| format!("metadata read failed: {err}"))?;
        if read == 0 {
            return Err("empty daemon metadata response".into());
        }
        let envelope: Value = serde_json::from_str(line.trim())
            .map_err(|err| format!("invalid daemon metadata JSON: {err}"))?;
        let payload = envelope
            .get("result")
            .or_else(|| envelope.get("data"))
            .unwrap_or(&envelope);
        let meta_val = if payload.get("pid").is_some() {
            payload.clone()
        } else if let Some(text) = payload.as_str() {
            serde_json::from_str::<Value>(text)
                .map_err(|err| format!("invalid inner metadata JSON: {err}"))?
        } else if envelope.get("ok") == Some(&Value::Bool(true)) {
            if let Some(output) = envelope.get("output").and_then(Value::as_str) {
                serde_json::from_str::<Value>(output)
                    .map_err(|err| format!("invalid output metadata JSON: {err}"))?
            } else {
                return Err(format!("unexpected daemon metadata envelope: {envelope}"));
            }
        } else {
            return Err(format!("unexpected daemon metadata envelope: {envelope}"));
        };
        serde_json::from_value::<DaemonMetadata>(meta_val)
            .map_err(|err| format!("decode daemon metadata: {err}"))
    })
    .await
    .map_err(|_| "metadata read timeout".to_string())?
}

async fn run_self_check(
    mcp: &McpClient,
    generation: u64,
    host_pid: u32,
    timeout: Duration,
) -> Result<SelfCheck, String> {
    timed("initialize", timeout, mcp.initialize()).await?;

    let health = timed(
        "health_report",
        timeout,
        mcp.call_tool("health_report", json!({ "include": ["bundle_identity"] })),
    )
    .await?;
    if health.get("isError").and_then(Value::as_bool) == Some(true) {
        return Err(format!(
            "health_report returned an error: {}",
            tool_error_text(&health)
        ));
    }
    let health_sc = structured_content(&health);
    if health_sc.get("overall").and_then(Value::as_str) != Some("ok") {
        return Err(format!("health_report overall was not ok: {}", health_sc));
    }
    let bundle_check = health_sc
        .get("checks")
        .and_then(Value::as_array)
        .and_then(|checks| {
            checks
                .iter()
                .find(|check| check.get("name").and_then(Value::as_str) == Some("bundle_identity"))
        })
        .ok_or_else(|| "health_report did not include bundle_identity".to_string())?;
    if bundle_check.get("status").and_then(Value::as_str) != Some("pass") {
        let message = bundle_check
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("bundle_identity check failed");
        return Err(format!("bundle_identity self-check failed: {message}"));
    }
    if let Some(parent_pid) = bundle_check
        .get("data")
        .and_then(|data| data.get("parent_process_id"))
        .and_then(Value::as_u64)
        && parent_pid != u64::from(host_pid)
    {
        return Err(format!(
            "bundle_identity parent process {parent_pid} is not tinybots ({host_pid})"
        ));
    }

    let permissions_result = timed(
        "check_permissions",
        timeout,
        mcp.call_tool("check_permissions", json!({})),
    )
    .await?;
    if permissions_result.get("isError").and_then(Value::as_bool) == Some(true) {
        return Err(format!(
            "check_permissions returned an error: {}",
            tool_error_text(&permissions_result)
        ));
    }
    let permissions_sc = structured_content(&permissions_result);
    let attribution = permissions_sc
        .pointer("/source/attribution")
        .and_then(Value::as_str);
    if attribution != Some("host") {
        return Err(format!(
            "check_permissions source.attribution was {attribution:?}, expected \"host\""
        ));
    }
    let macos = cfg!(target_os = "macos");
    let permissions = PermissionsSnapshot {
        accessibility: permissions_sc
            .get("accessibility")
            .and_then(Value::as_bool)
            .unwrap_or(!macos),
        screen_recording: permissions_sc
            .get("screen_recording")
            .and_then(Value::as_bool)
            .unwrap_or(!macos),
        full_disk_access: false,
    };

    let tools_result = timed("tools/list", timeout, mcp.tools_list()).await?;
    let availability = CuaAvailability::from_tools_list_result(generation, &tools_result)
        .map_err(|err| format!("tools/list was invalid: {err}"))?;

    Ok(SelfCheck {
        tools: availability.tools,
        permissions,
    })
}

async fn timed<T>(
    label: &str,
    timeout: Duration,
    future: impl std::future::Future<Output = Result<T, McpError>>,
) -> Result<T, String> {
    match tokio::time::timeout(timeout, future).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(err)) => Err(format!("{label} failed: {err}")),
        Err(_) => Err(format!("{label} timed out after {timeout:?}")),
    }
}

fn structured_content(result: &Value) -> Value {
    if let Some(value) = result
        .get("structuredContent")
        .filter(|value| !value.is_null())
    {
        return value.clone();
    }
    if let Some(text) = result
        .get("content")
        .and_then(Value::as_array)
        .and_then(|content| {
            content.iter().find_map(|item| {
                if item.get("type").and_then(Value::as_str) == Some("text") {
                    item.get("text").and_then(Value::as_str)
                } else {
                    None
                }
            })
        })
        && let Ok(value) = serde_json::from_str::<Value>(text)
    {
        return value;
    }
    result.clone()
}

fn tool_error_text(result: &Value) -> String {
    result
        .get("content")
        .and_then(Value::as_array)
        .and_then(|content| {
            content.iter().find_map(|item| {
                if item.get("type").and_then(Value::as_str) == Some("text") {
                    item.get("text").and_then(Value::as_str).map(str::to_string)
                } else {
                    None
                }
            })
        })
        .unwrap_or_else(|| result.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PIN_FILE: &str = include_str!("../../cua-driver.pin.json");

    #[test]
    fn pinned_cua_driver_pin_matches_host_constants() {
        let pin: Value = serde_json::from_str(PIN_FILE).expect("pin file must be valid JSON");
        assert_eq!(pin["tag"].as_str(), Some(PINNED_CUA_TAG));
        assert_eq!(pin["version"].as_str(), Some(PINNED_DRIVER_VERSION));
        assert_eq!(pin["commit"].as_str(), Some(PINNED_CUA_SHA));
        assert_eq!(
            pin["tag"].as_str(),
            Some(format!("cua-driver-rs-v{PINNED_DRIVER_VERSION}").as_str())
        );
        assert_eq!(pin["platform"].as_str(), Some("darwin"));
        assert_eq!(pin["arch"].as_str(), Some("arm64"));
        assert_eq!(
            pin["archive"].as_str(),
            Some(
                format!(
                    "cua-driver-rs-{}-darwin-arm64.tar.gz",
                    PINNED_DRIVER_VERSION
                )
                .as_str()
            )
        );
        assert_eq!(PINNED_CUA_SHA.len(), 40);
        assert!(PINNED_CUA_SHA.bytes().all(|byte| byte.is_ascii_hexdigit()));
        let checksum = pin["sha256"].as_str().expect("pin sha256 must be a string");
        assert_eq!(checksum.len(), 64);
        assert!(
            checksum
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        );
    }
}
