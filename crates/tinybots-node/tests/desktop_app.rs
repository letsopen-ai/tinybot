#![cfg(unix)]

use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tempfile::TempDir;
use tinybots_node::audit::AuditRecord;
use tinybots_node::autostart::Autostart;
use tinybots_node::client::dummy_call_request;
use tinybots_node::clock::SystemClock;
use tinybots_node::desktop::{
    AppPaths, BROKEN_SETTINGS_PREFIX, DesktopApp, DesktopAppConfig, read_paused_file,
};
use tinybots_node::hub_open::UrlOpener;
use tinybots_node::identity::{
    FallbackKeyStore, FileKeyStore, KeyStore, KeyStoreError, NodeIdentity,
};
use tinybots_node::notify::{ActivityNotice, NoopNotifier, Notifier};
use tinybots_node::pairing::PairedCredentials;
use tinybots_node::permissions::settings::{
    AgentsSettings, CommandsSettings, FilesSettings, LimitsSettings, ScreenSettings, Settings,
    load_settings, write_settings_atomic,
};
use tinybots_node::picker::FolderPicker;
use tinybots_node::proxy::ProxyMode;
use tinybots_node::screen::{
    PermissionKind, PermissionRequester, PermissionsSnapshot, ScreenHostConfig, ScreenSupport,
};
use tinybots_protocol::{Frame, Origin, Platform, ResultStatus, ToolKind};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{WebSocketStream, accept_async};

// ---- fake cua driver helper ----

fn fake_driver() -> &'static PathBuf {
    static PATH: OnceLock<PathBuf> = OnceLock::new();
    PATH.get_or_init(|| {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("support")
            .join("fake_cua_driver.rs");
        let output = std::env::temp_dir().join(format!(
            "tinybot-fake-cua-driver-desktop-{}",
            std::process::id()
        ));
        let status = Command::new("rustc")
            .arg("--edition")
            .arg("2021")
            .arg(&source)
            .arg("-o")
            .arg(&output)
            .status()
            .expect("run rustc for fake cua-driver");
        assert!(status.success(), "fake cua-driver failed to compile");
        output
    })
}

// ---- fake requester / autostart / picker ----

struct FakeRequester {
    state: StdMutex<PermissionsSnapshot>,
    grant_on_request: AtomicBool,
    accessibility_requests: AtomicUsize,
    screen_recording_requests: AtomicUsize,
    open_fda_requests: AtomicUsize,
    open_permission_requests: StdMutex<Vec<PermissionKind>>,
    open_permission_error: StdMutex<Option<String>>,
    reopen_requests: AtomicUsize,
    reopen_error: StdMutex<Option<String>>,
}

impl FakeRequester {
    fn new(state: PermissionsSnapshot) -> Arc<Self> {
        Arc::new(Self {
            state: StdMutex::new(state),
            grant_on_request: AtomicBool::new(false),
            accessibility_requests: AtomicUsize::new(0),
            screen_recording_requests: AtomicUsize::new(0),
            open_fda_requests: AtomicUsize::new(0),
            open_permission_requests: StdMutex::new(Vec::new()),
            open_permission_error: StdMutex::new(None),
            reopen_requests: AtomicUsize::new(0),
            reopen_error: StdMutex::new(None),
        })
    }

    fn granted() -> Arc<Self> {
        Self::new(PermissionsSnapshot::granted())
    }

    fn missing() -> Arc<Self> {
        Self::new(PermissionsSnapshot::default())
    }

    fn set_grant_on_request(&self, grant: bool) {
        self.grant_on_request.store(grant, Ordering::SeqCst);
    }

    fn set(&self, state: PermissionsSnapshot) {
        *self.state.lock().expect("requester state") = state;
    }

    fn set_full_disk_access(&self, granted: bool) {
        self.state.lock().expect("requester state").full_disk_access = granted;
    }

    fn set_reopen_error(&self, error: Option<&str>) {
        *self.reopen_error.lock().expect("reopen error") = error.map(str::to_string);
    }

    fn open_permission_requests(&self) -> Vec<PermissionKind> {
        self.open_permission_requests
            .lock()
            .expect("open permission requests")
            .clone()
    }

    fn set_open_permission_error(&self, error: Option<&str>) {
        *self
            .open_permission_error
            .lock()
            .expect("open permission error") = error.map(str::to_string);
    }
}

impl PermissionRequester for FakeRequester {
    fn snapshot(&self) -> PermissionsSnapshot {
        *self.state.lock().expect("requester state")
    }

    fn request_accessibility(&self) -> PermissionsSnapshot {
        self.accessibility_requests.fetch_add(1, Ordering::SeqCst);
        if self.grant_on_request.load(Ordering::SeqCst) {
            self.state.lock().expect("requester state").accessibility = true;
        }
        self.snapshot()
    }

    fn request_screen_recording(&self) -> PermissionsSnapshot {
        self.screen_recording_requests
            .fetch_add(1, Ordering::SeqCst);
        if self.grant_on_request.load(Ordering::SeqCst) {
            self.state.lock().expect("requester state").screen_recording = true;
        }
        self.snapshot()
    }

    fn open_full_disk_access_settings(&self) -> Result<(), String> {
        self.open_fda_requests.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    fn open_permission_settings(&self, kind: PermissionKind) -> Result<(), String> {
        self.open_permission_requests
            .lock()
            .expect("open permission requests")
            .push(kind);
        if let Some(error) = self
            .open_permission_error
            .lock()
            .expect("open permission error")
            .clone()
        {
            return Err(error);
        }
        Ok(())
    }

    fn reopen_app(&self) -> Result<(), String> {
        self.reopen_requests.fetch_add(1, Ordering::SeqCst);
        if let Some(error) = self.reopen_error.lock().expect("reopen error").clone() {
            return Err(error);
        }
        Ok(())
    }
}

struct FakeAutostart {
    enabled: AtomicBool,
}

impl FakeAutostart {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            enabled: AtomicBool::new(false),
        })
    }
}

impl Autostart for FakeAutostart {
    fn is_enabled(&self) -> Result<bool, String> {
        Ok(self.enabled.load(Ordering::SeqCst))
    }

    fn set_enabled(&self, enabled: bool) -> Result<(), String> {
        self.enabled.store(enabled, Ordering::SeqCst);
        Ok(())
    }
}

struct FakePicker {
    picked: StdMutex<Option<String>>,
}

impl FakePicker {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            picked: StdMutex::new(None),
        })
    }
}

impl FolderPicker for FakePicker {
    fn pick_folder(&self) -> Result<Option<String>, String> {
        Ok(self.picked.lock().expect("picker").clone())
    }
}

// ---- notification and opener fakes ----

#[derive(Default)]
struct RecordingNotifier {
    notices: StdMutex<Vec<ActivityNotice>>,
}

impl RecordingNotifier {
    fn notices(&self) -> Vec<ActivityNotice> {
        self.notices.lock().expect("notices").clone()
    }
}

impl Notifier for RecordingNotifier {
    fn notify(&self, notice: &ActivityNotice) {
        self.notices.lock().expect("notices").push(notice.clone());
    }
}

#[derive(Default)]
struct FakeUrlOpener {
    opened: StdMutex<Vec<String>>,
    error: StdMutex<Option<String>>,
}

impl FakeUrlOpener {
    fn opened(&self) -> Vec<String> {
        self.opened.lock().expect("opened").clone()
    }

    fn set_error(&self, error: Option<&str>) {
        *self.error.lock().expect("opener error") = error.map(str::to_string);
    }
}

impl UrlOpener for FakeUrlOpener {
    fn open(&self, url: &str) -> Result<(), String> {
        if let Some(error) = self.error.lock().expect("opener error").clone() {
            return Err(error);
        }
        self.opened.lock().expect("opened").push(url.to_string());
        Ok(())
    }
}

// ---- test app configuration ----

#[allow(clippy::too_many_arguments)]
fn test_config(
    paths: AppPaths,
    key_store: Arc<dyn KeyStore>,
    home: PathBuf,
    requester: Arc<FakeRequester>,
    autostart: Arc<FakeAutostart>,
    picker: Arc<FakePicker>,
    search_path: Option<OsString>,
    screen_config: ScreenHostConfig,
) -> DesktopAppConfig {
    test_config_with(
        paths,
        key_store,
        home,
        requester,
        autostart,
        picker,
        search_path,
        screen_config,
        Arc::new(NoopNotifier),
        Arc::new(FakeUrlOpener::default()),
    )
}

#[allow(clippy::too_many_arguments)]
fn test_config_with(
    paths: AppPaths,
    key_store: Arc<dyn KeyStore>,
    home: PathBuf,
    requester: Arc<FakeRequester>,
    autostart: Arc<FakeAutostart>,
    picker: Arc<FakePicker>,
    search_path: Option<OsString>,
    mut screen_config: ScreenHostConfig,
    notifier: Arc<dyn Notifier>,
    url_opener: Arc<dyn UrlOpener>,
) -> DesktopAppConfig {
    screen_config.binary_path = Some(fake_driver().clone());
    screen_config.host_bundle_id = "ai.letsopen.tinybots.test".to_string();
    screen_config.screen_support = Some(ScreenSupport::Supported);
    screen_config.startup_timeout = Duration::from_secs(3);
    screen_config.shutdown_timeout = Duration::from_millis(500);
    screen_config.restart_delay = Duration::from_millis(60);
    DesktopAppConfig {
        paths,
        key_store,
        audit_clock: Arc::new(SystemClock),
        home_dir: Some(home),
        start_settings_watcher: false,
        program_search_path: search_path,
        screen_host_config: screen_config,
        permission_requester: Some(requester as Arc<dyn PermissionRequester>),
        autostart: autostart as Arc<dyn Autostart>,
        folder_picker: picker as Arc<dyn FolderPicker>,
        notifier,
        url_opener,
        platform: Platform::Macos,
        proxy_mode: ProxyMode::Direct,
        hostname: Some("testhost".to_string()),
        test_build: false,
    }
}

fn create_paths(root: &str) -> (TempDir, AppPaths, PathBuf, PathBuf, PathBuf, PathBuf) {
    let temp = tempfile::Builder::new()
        .prefix(root)
        .tempdir()
        .expect("tempdir");
    let paths = AppPaths::in_dir(temp.path().join("config"));
    let home = temp.path().join("home");
    let project = temp.path().join("project");
    let fake_bin = temp.path().join("bin");
    let control_dir = temp.path().join("control");
    for dir in [&home, &project, &fake_bin, &control_dir] {
        fs::create_dir_all(dir).expect("create test dir");
    }
    (temp, paths, home, project, fake_bin, control_dir)
}

#[tokio::test]
async fn an_unavailable_screen_is_calm_and_offers_no_screen_tools() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("screen-unavailable");
    let mut settings = Settings::default();
    settings.screen.enabled = true;
    write_settings_atomic(&paths.settings_path, &settings).expect("write settings");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    write_pairing(&paths, &key_store, "ws://127.0.0.1:9/ws/node".to_string());

    let mut config = test_config(
        paths.clone(),
        key_store,
        home,
        FakeRequester::missing(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    );
    config.platform = Platform::Linux;
    config.screen_host_config.screen_support = Some(ScreenSupport::Unavailable(
        "Screen control is unavailable in this Wayland session.".to_string(),
    ));
    let app = DesktopApp::new(config);
    app.start().await.expect("start");

    let deadline = Instant::now() + Duration::from_secs(5);
    let snapshot = loop {
        let snapshot = app.snapshot().await;
        if snapshot.screen.state == "unavailable" {
            break snapshot;
        }
        assert!(
            Instant::now() < deadline,
            "screen never became unavailable: {:?}",
            snapshot.screen
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(
        snapshot.screen.reason.as_deref(),
        Some("Screen control is unavailable in this Wayland session.")
    );
    assert!(!snapshot.permissions.accessibility);
    assert!(!snapshot.permissions.screen_recording);
    assert!(!snapshot.show_full_disk_access_step);
    let tools = app.tools_snapshot();
    assert!(
        tools.tools.iter().all(|tool| tool.kind != ToolKind::Screen),
        "screen tools must not be offered while screen control is unavailable"
    );

    app.shutdown().await;
}

fn write_pairing(paths: &AppPaths, key_store: &FileKeyStore, ws_url: String) {
    let identity = NodeIdentity::generate();
    key_store
        .store_private_key(&identity.private_bytes())
        .expect("store key");
    let credentials = PairedCredentials {
        machine_id: "m_test".to_string(),
        hub_id: "hub_main".to_string(),
        hub_url: "http://127.0.0.1:9".to_string(),
        ws_url,
        hostname: "testhost".to_string(),
    };
    fs::create_dir_all(&paths.config_dir).expect("config dir");
    fs::write(
        &paths.credentials_path,
        serde_json::to_vec_pretty(&credentials).expect("credentials json"),
    )
    .expect("write credentials");
}

fn write_credentials(paths: &AppPaths, ws_url: String) {
    let credentials = PairedCredentials {
        machine_id: "m_test".to_string(),
        hub_id: "hub_main".to_string(),
        hub_url: "http://127.0.0.1:9".to_string(),
        ws_url,
        hostname: "testhost".to_string(),
    };
    fs::create_dir_all(&paths.config_dir).expect("config dir");
    fs::write(
        &paths.credentials_path,
        serde_json::to_vec_pretty(&credentials).expect("credentials json"),
    )
    .expect("write credentials");
}

struct FakeKeyStore {
    key: StdMutex<Option<[u8; 32]>>,
    denied: AtomicBool,
    load_count: AtomicUsize,
    block_loads: AtomicBool,
    gate: (StdMutex<LoadGate>, Condvar),
    delete_count: AtomicUsize,
    block_deletes: AtomicBool,
    delete_gate: (StdMutex<LoadGate>, Condvar),
}

struct LoadGate {
    released: bool,
}

impl FakeKeyStore {
    fn new(key: Option<[u8; 32]>) -> Arc<Self> {
        Arc::new(Self {
            key: StdMutex::new(key),
            denied: AtomicBool::new(false),
            load_count: AtomicUsize::new(0),
            block_loads: AtomicBool::new(false),
            gate: (StdMutex::new(LoadGate { released: false }), Condvar::new()),
            delete_count: AtomicUsize::new(0),
            block_deletes: AtomicBool::new(false),
            delete_gate: (StdMutex::new(LoadGate { released: false }), Condvar::new()),
        })
    }

    fn set_denied(&self, denied: bool) {
        self.denied.store(denied, Ordering::SeqCst);
    }

    fn set_blocking(&self) {
        self.arm_blocking_load();
    }

    fn arm_blocking_load(&self) {
        let (lock, _) = &self.gate;
        lock.lock().expect("load gate").released = false;
        self.block_loads.store(true, Ordering::SeqCst);
    }

    fn release_loads(&self) {
        let (lock, condvar) = &self.gate;
        let mut gate = lock.lock().expect("load gate");
        gate.released = true;
        condvar.notify_all();
    }

    fn load_count(&self) -> usize {
        self.load_count.load(Ordering::SeqCst)
    }

    fn set_blocking_deletes(&self) {
        let (lock, _) = &self.delete_gate;
        lock.lock().expect("delete gate").released = false;
        self.block_deletes.store(true, Ordering::SeqCst);
    }

    fn release_deletes(&self) {
        let (lock, condvar) = &self.delete_gate;
        let mut gate = lock.lock().expect("delete gate");
        gate.released = true;
        condvar.notify_all();
    }

    fn delete_count(&self) -> usize {
        self.delete_count.load(Ordering::SeqCst)
    }

    fn key_snapshot(&self) -> Option<[u8; 32]> {
        *self.key.lock().expect("key")
    }
}

impl KeyStore for FakeKeyStore {
    fn store_private_key(&self, key: &[u8; 32]) -> Result<(), KeyStoreError> {
        if self.denied.load(Ordering::SeqCst) {
            return Err(KeyStoreError::Keychain(
                "keychain access denied".to_string(),
            ));
        }
        *self.key.lock().expect("key") = Some(*key);
        Ok(())
    }

    fn load_private_key(&self) -> Result<Option<[u8; 32]>, KeyStoreError> {
        self.load_count.fetch_add(1, Ordering::SeqCst);
        if self.block_loads.load(Ordering::SeqCst) {
            let (lock, condvar) = &self.gate;
            let mut gate = lock.lock().expect("load gate");
            while !gate.released {
                gate = condvar.wait(gate).expect("load gate wait");
            }
        }
        if self.denied.load(Ordering::SeqCst) {
            return Err(KeyStoreError::Keychain(
                "keychain access denied".to_string(),
            ));
        }
        Ok(*self.key.lock().expect("key"))
    }

    fn delete_private_key(&self) -> Result<(), KeyStoreError> {
        self.delete_count.fetch_add(1, Ordering::SeqCst);
        if self.block_deletes.load(Ordering::SeqCst) {
            let (lock, condvar) = &self.delete_gate;
            let mut gate = lock.lock().expect("delete gate");
            while !gate.released {
                gate = condvar.wait(gate).expect("delete gate wait");
            }
        }
        if self.denied.load(Ordering::SeqCst) {
            return Err(KeyStoreError::Keychain(
                "keychain access denied".to_string(),
            ));
        }
        *self.key.lock().expect("key") = None;
        Ok(())
    }
}

fn default_search_path(fake_bin: &Path) -> OsString {
    let mut dirs = vec![fake_bin.to_path_buf()];
    for path in ["/usr/bin", "/bin"] {
        let path = PathBuf::from(path);
        if path.is_dir() && !dirs.contains(&path) {
            dirs.push(path);
        }
    }
    std::env::join_paths(dirs).expect("join test PATH")
}

fn write_script(path: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(path, body).expect("write fake program");
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).expect("chmod fake program");
}

// ---- websocket fake Hub helpers ----

type Ws = WebSocketStream<TcpStream>;

async fn send_frame(ws: &mut Ws, frame: &Frame) {
    let json = frame.to_json_string().expect("serialize frame");
    ws.send(Message::Text(json.into()))
        .await
        .expect("send frame");
}

async fn recv_frame(ws: &mut Ws, timeout: Duration) -> Option<Frame> {
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return None;
        }
        match tokio::time::timeout(remaining, ws.next()).await {
            Err(_) | Ok(None) | Ok(Some(Err(_))) => return None,
            Ok(Some(Ok(Message::Close(_)))) => return None,
            Ok(Some(Ok(Message::Text(text)))) => {
                let Ok(frame) = Frame::from_json_str(&text) else {
                    continue;
                };
                match frame {
                    Frame::Pong { .. } => continue,
                    Frame::Ping { ts } => {
                        let pong = Frame::Pong { ts }.to_json_string().expect("pong");
                        let _ = ws.send(Message::Text(pong.into())).await;
                        continue;
                    }
                    other => return Some(other),
                }
            }
            Ok(Some(Ok(_))) => {}
        }
    }
}

async fn accept_handshake(
    listener: &TcpListener,
    machine_id: &str,
    hub_id: &str,
    nonce: &str,
) -> (Ws, Frame) {
    let (tcp, _) = tokio::time::timeout(Duration::from_secs(4), listener.accept())
        .await
        .expect("accept timed out")
        .expect("accept");
    let mut ws = accept_async(tcp).await.expect("websocket accept");

    let hello = recv_frame(&mut ws, Duration::from_secs(2))
        .await
        .expect("hello frame");
    match hello {
        Frame::Hello {
            m, hub_id: got_hub, ..
        } => {
            assert_eq!(m, machine_id);
            assert_eq!(got_hub, hub_id);
        }
        other => panic!("expected hello, got {other:?}"),
    }

    send_frame(
        &mut ws,
        &Frame::Challenge {
            nonce: nonce.to_string(),
        },
    )
    .await;
    let auth = recv_frame(&mut ws, Duration::from_secs(2))
        .await
        .expect("auth frame");
    match auth {
        Frame::Auth { sig } => assert!(!sig.is_empty()),
        other => panic!("expected auth, got {other:?}"),
    }
    let status = recv_frame(&mut ws, Duration::from_secs(2))
        .await
        .expect("initial status");
    assert!(matches!(status, Frame::Status { .. }));
    (ws, status)
}

fn call_frame_named(
    machine_id: &str,
    id: &str,
    bot: &str,
    bot_name: Option<&str>,
    tool: &str,
    args: Value,
) -> Frame {
    let map = args.as_object().cloned().unwrap_or_default();
    Frame::Call {
        m: machine_id.to_string(),
        id: id.to_string(),
        bot: bot.to_string(),
        bot_name: bot_name.map(str::to_string),
        bot_avatar: None,
        origin: Origin::Chat,
        deadline_ms: None,
        mcp: dummy_call_request(tool, map),
    }
}

fn call_frame(machine_id: &str, id: &str, bot: &str, tool: &str, args: Value) -> Frame {
    call_frame_named(machine_id, id, bot, None, tool, args)
}

fn daemon_pids(events_path: &Path) -> Vec<i32> {
    fs::read_to_string(events_path)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| {
            let rest = line.strip_prefix("daemon_start ")?;
            rest.split_whitespace()
                .find_map(|part| part.strip_prefix("pid=")?.parse::<i32>().ok())
        })
        .collect()
}

async fn wait_for_status_paused(ws: &mut Ws, expected: bool, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let Some(frame) = recv_frame(ws, remaining).await else {
            return false;
        };
        if let Frame::Status { paused, .. } = frame
            && paused == expected
        {
            return true;
        }
    }
    false
}

async fn wait_for_results(
    ws: &mut Ws,
    ids: &[&str],
    timeout: Duration,
) -> Vec<(String, ResultStatus, Option<String>)> {
    let mut wanted: HashSet<String> = ids.iter().map(|id| (*id).to_string()).collect();
    let mut results = Vec::new();
    let deadline = Instant::now() + timeout;
    while !wanted.is_empty() && Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let Some(frame) = recv_frame(ws, remaining).await else {
            break;
        };
        if let Frame::Result {
            id, status, error, ..
        } = frame
            && wanted.remove(&id)
        {
            results.push((id, status, error));
        }
    }
    results
}

async fn wait_until_async<F, Fut>(timeout: Duration, mut check: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("condition was not met before timeout");
}

fn pid_alive(pid: i32) -> bool {
    // SAFETY: signal 0 only probes existence.
    let rc = unsafe { libc::kill(pid, 0) };
    if rc == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

async fn wait_pid_dead(pid: i32, label: &str) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while pid_alive(pid) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!pid_alive(pid), "{label} (pid {pid}) is still alive");
}

fn read_pid_file(path: &Path) -> i32 {
    fs::read_to_string(path)
        .expect("pid file")
        .trim()
        .parse()
        .expect("pid")
}

// ---- fake pairing HTTP server ----

async fn spawn_pair_server(
    status: u16,
    body: String,
) -> (
    String,
    oneshot::Receiver<Value>,
    tokio::task::JoinHandle<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let port = listener.local_addr().expect("addr").port();
    let (tx, rx) = oneshot::channel();
    let task = tokio::spawn(async move {
        let (mut tcp, _) = listener.accept().await.expect("accept");
        let mut buf = Vec::new();
        let mut tmp = [0u8; 1024];
        let mut header_end = None;
        let mut content_length = 0usize;
        while header_end.is_none() {
            let n = tcp.read(&mut tmp).await.expect("read");
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let headers = String::from_utf8_lossy(&buf[..pos]).to_lowercase();
                for line in headers.lines() {
                    if let Some((k, v)) = line.split_once(':')
                        && k.trim() == "content-length"
                    {
                        content_length = v.trim().parse().unwrap_or(0);
                    }
                }
            }
        }
        let header_end = header_end.unwrap_or(buf.len());
        while buf.len() < header_end + content_length {
            let n = tcp.read(&mut tmp).await.expect("read body");
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
        }
        let body_bytes = &buf[header_end..buf.len().min(header_end + content_length)];
        let parsed: Value = serde_json::from_slice(body_bytes).unwrap_or_default();
        let _ = tx.send(parsed);
        let reason = if status == 200 { "OK" } else { "Error" };
        let response = format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = tcp.write_all(response.as_bytes()).await;
        let _ = tcp.shutdown().await;
    });
    (format!("http://127.0.0.1:{port}"), rx, task)
}

// ---- tests ----

/// A test copy of the app once paired with the owner's real Hub. The Hub then
/// listed this computer twice and removing the "old" entry unpaired the
/// installed app.
#[tokio::test]
async fn test_build_pairs_only_with_a_hub_on_this_computer() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("test-build");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let mut config = test_config(
        paths.clone(),
        key_store.clone(),
        home,
        FakeRequester::new(PermissionsSnapshot {
            accessibility: true,
            screen_recording: true,
            full_disk_access: true,
        }),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    );
    config.test_build = true;
    let app = DesktopApp::new(config);
    app.start().await.expect("start unpaired");
    assert!(app.snapshot().await.test_build);

    // `.invalid` never resolves, so a missing check fails without reaching a Hub.
    for (address, code) in [
        ("https://hub.invalid", "K7M9-Q2X4-8RTV"),
        ("https://hub.invalid/#pair=K7M9-Q2X4-8RTV", ""),
        ("https://localhost.hub.invalid", "K7M9-Q2X4-8RTV"),
    ] {
        let err = app.pair(address, code).await.expect_err("must refuse");
        assert_eq!(err, tinybots_node::desktop::TEST_BUILD_PAIRING_REFUSED);
    }
    assert!(!paths.credentials_path.exists());
    assert!(key_store.load_private_key().expect("key").is_none());

    // A fake Hub on this computer still works for end-to-end tests.
    let (base_url, _rx, task) = spawn_pair_server(
        200,
        json!({
            "machine_id": "m_test_build",
            "hub_id": "hub_main",
            "ws_url": "ws://127.0.0.1:9/ws/node"
        })
        .to_string(),
    )
    .await;
    app.pair(&base_url, "K7M9-Q2X4-8RTV")
        .await
        .expect("local Hub pairs");
    assert!(app.is_paired_now());
    task.await.expect("pair server");
    app.shutdown().await;
}

#[tokio::test]
async fn pairing_errors_are_clear_and_success_connects_at_once_then_unpair_cleans_up() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("pairing");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let autostart = FakeAutostart::new();
    let picker = FakePicker::new();
    let requester = FakeRequester::new(PermissionsSnapshot {
        accessibility: true,
        screen_recording: true,
        full_disk_access: false,
    });
    let app = DesktopApp::new(test_config(
        paths.clone(),
        key_store.clone(),
        home,
        requester,
        autostart,
        picker,
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    app.start().await.expect("start unpaired");
    let initial = app.snapshot().await;
    assert!(!initial.paired);
    assert!(initial.show_full_disk_access_step);
    assert!(!initial.permissions.full_disk_access);
    assert_eq!(initial.tray_state, "not_paired");
    assert!(!initial.settings.screen.enabled);
    assert!(!initial.autostart_enabled);
    assert!(!initial.codex_found && !initial.claude_found);

    // Wrong or already-used code.
    let (wrong_url, _rx, task) = spawn_pair_server(
        401,
        json!({ "error": "pairing code not found" }).to_string(),
    )
    .await;
    let err = app
        .pair(&wrong_url, "0000-0000-0000")
        .await
        .expect_err("wrong code must fail");
    assert!(
        err.contains("wrong or has already been used"),
        "message was {err}"
    );
    assert!(!app.is_paired_now());
    assert!(key_store.load_private_key().expect("key").is_none());
    task.await.expect("server");

    // Expired code.
    let (expired_url, _rx, task) =
        spawn_pair_server(410, json!({ "error": "pairing code expired" }).to_string()).await;
    let err = app
        .pair(&expired_url, "K7M9-Q2X4-8RTV")
        .await
        .expect_err("expired code must fail");
    assert!(err.contains("expired"), "message was {err}");
    task.await.expect("server");

    // Unreachable Hub.
    let closed = TcpListener::bind("127.0.0.1:0").await.expect("ephemeral");
    let closed_port = closed.local_addr().expect("addr").port();
    drop(closed);
    let err = app
        .pair(&format!("http://127.0.0.1:{closed_port}"), "K7M9-Q2X4-8RTV")
        .await
        .expect_err("unreachable Hub must fail");
    assert!(err.contains("Could not reach the Hub"), "message was {err}");

    // Successful pairing connects at once.
    let ws_listener = TcpListener::bind("127.0.0.1:0").await.expect("ws listener");
    let ws_port = ws_listener.local_addr().expect("addr").port();
    let (base_url, request_rx, task) = spawn_pair_server(
        200,
        json!({
            "machine_id": "m_pair_test",
            "hub_id": "hub_main",
            "name": "testhost",
            "ws_url": format!("ws://127.0.0.1:{ws_port}/ws/node")
        })
        .to_string(),
    )
    .await;
    app.pair(&format!("{base_url}/#pair=K7M9-Q2X4-8RTV"), "")
        .await
        .expect("pair succeeds from one pasted pairing link");
    let request = tokio::time::timeout(Duration::from_secs(2), request_rx)
        .await
        .expect("request timeout")
        .expect("request");
    assert_eq!(request["code"], "K7M9Q2X48RTV");
    assert_eq!(request["hostname"], "testhost");
    assert_eq!(request["platform"], "macos");
    assert_eq!(request["pubkey"].as_str().expect("pubkey").len(), 43);
    task.await.expect("pair server");

    let (mut ws, status) =
        accept_handshake(&ws_listener, "m_pair_test", "hub_main", "nonce_pair").await;
    match status {
        Frame::Status { paused, .. } => assert!(!paused),
        other => panic!("expected status, got {other:?}"),
    }
    let snapshot = app.snapshot().await;
    assert!(snapshot.paired);
    assert!(
        !snapshot.show_full_disk_access_step,
        "first step is only before pairing"
    );
    assert!(
        !snapshot.permissions.full_disk_access,
        "Full Disk Access row still reports Missing for paired computers"
    );
    assert_eq!(snapshot.hub_address.as_deref(), Some(base_url.as_str()));
    assert!(app.is_paired_now());
    assert!(key_store.load_private_key().expect("key").is_some());
    assert!(paths.credentials_path.is_file());

    // Unpair stops the node and removes local credentials and key.
    app.unpair().await.expect("unpair");
    let after = app.snapshot().await;
    assert!(!after.paired);
    assert_eq!(after.tray_state, "not_paired");
    assert!(key_store.load_private_key().expect("key").is_none());
    assert!(!paths.credentials_path.exists());
    let closed = tokio::time::timeout(
        Duration::from_secs(2),
        recv_frame(&mut ws, Duration::from_secs(1)),
    )
    .await
    .expect("timeout waiting for close");
    assert!(closed.is_none());
    app.shutdown().await;
}

#[tokio::test]
async fn pause_survives_restart_reports_status_and_only_resume_clears_it() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("pause");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let ws_port = listener.local_addr().expect("addr").port();
    write_pairing(
        &paths,
        &key_store,
        format!("ws://127.0.0.1:{ws_port}/ws/node"),
    );

    let make_app = || {
        DesktopApp::new(test_config(
            paths.clone(),
            key_store.clone(),
            home.clone(),
            FakeRequester::granted(),
            FakeAutostart::new(),
            FakePicker::new(),
            Some(default_search_path(&fake_bin)),
            ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
                .with_isolated_home_dir(control_dir.clone()),
        ))
    };

    // First run: connect, Stop, status paused true.
    let app1 = make_app();
    app1.start().await.expect("start 1");
    let (mut ws1, status1) = accept_handshake(&listener, "m_test", "hub_main", "n1").await;
    assert!(matches!(status1, Frame::Status { paused: false, .. }));
    assert!(!read_paused_file(&paths.paused_path));
    app1.stop().await.expect("stop");
    assert!(
        wait_for_status_paused(&mut ws1, true, Duration::from_secs(2)).await,
        "node did not send paused status after Stop"
    );
    let snapshot = app1.snapshot().await;
    assert!(snapshot.paused);
    assert_eq!(snapshot.tray_state, "paused");
    assert!(read_paused_file(&paths.paused_path));
    drop(ws1);
    app1.shutdown().await;

    // Second run (simulated app restart): starts paused, server sees paused true.
    let app2 = make_app();
    app2.start().await.expect("start 2");
    let (mut ws2, status2) = accept_handshake(&listener, "m_test", "hub_main", "n2").await;
    assert!(
        matches!(status2, Frame::Status { paused: true, .. }),
        "initial status after restart must be paused, got {status2:?}"
    );
    let snapshot = app2.snapshot().await;
    assert!(snapshot.paused);
    assert_eq!(snapshot.tray_state, "paused");
    assert!(snapshot.connected);

    // A call while paused gets the existing paused result and is not executed.
    send_frame(
        &mut ws2,
        &call_frame("m_test", "run:while-paused", "sunny", "click", json!({})),
    )
    .await;
    let results = wait_for_results(&mut ws2, &["run:while-paused"], Duration::from_secs(2)).await;
    assert_eq!(results.len(), 1, "expected paused result");
    assert_eq!(results[0].1, ResultStatus::Paused);
    assert!(
        results[0]
            .2
            .as_deref()
            .is_some_and(|message| message.contains("paused"))
    );

    // Resume clears the pause, removes the persisted file and reports paused false.
    app2.resume().await.expect("resume");
    assert!(
        wait_for_status_paused(&mut ws2, false, Duration::from_secs(2)).await,
        "node did not send resumed status"
    );
    assert!(!read_paused_file(&paths.paused_path));
    let resumed = app2.snapshot().await;
    assert!(!resumed.paused);
    assert_ne!(resumed.tray_state, "paused");

    // A call after Resume reaches the policy, not the paused result.
    send_frame(
        &mut ws2,
        &call_frame("m_test", "run:after-resume", "sunny", "click", json!({})),
    )
    .await;
    let results = wait_for_results(&mut ws2, &["run:after-resume"], Duration::from_secs(2)).await;
    assert_eq!(results.len(), 1, "expected rejected_local result");
    assert_eq!(results[0].1, ResultStatus::RejectedLocal);
    app2.shutdown().await;
}

#[tokio::test]
async fn stop_kills_running_command_agent_and_fake_screen_driver_then_resume_restarts_driver() {
    let (temp, paths, home, project, fake_bin, control_dir) = create_paths("stop");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));

    let cmd_pid_path = temp.path().join("cmd.pid");
    let codex_pid_path = temp.path().join("codex.pid");
    write_script(
        &fake_bin.join("slowcmd"),
        &format!(
            "#!/bin/sh\nsleep 60 &\necho $! > '{}'\nwait\n",
            cmd_pid_path.display()
        ),
    );
    write_script(
        &fake_bin.join("codex"),
        &format!(
            "#!/bin/sh\nsleep 60 &\necho $! > '{}'\nwait\n",
            codex_pid_path.display()
        ),
    );

    let project_path = project.to_string_lossy().into_owned();
    let settings = Settings {
        limits: LimitsSettings { concurrency: 5 },
        screen: ScreenSettings { enabled: true },
        agents: AgentsSettings {
            codex: true,
            claude: false,
            timeout_min: 30,
            ..Default::default()
        },
        ..Default::default()
    };
    write_settings_atomic(&paths.settings_path, &settings).expect("write settings");

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let ws_port = listener.local_addr().expect("addr").port();
    write_pairing(
        &paths,
        &key_store,
        format!("ws://127.0.0.1:{ws_port}/ws/node"),
    );

    let app = DesktopApp::new(test_config(
        paths.clone(),
        key_store,
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir.clone()),
    ));
    app.start().await.expect("start");
    let (mut ws, _status) = accept_handshake(&listener, "m_test", "hub_main", "n_stop").await;

    wait_until_async(Duration::from_secs(5), || async {
        app.snapshot().await.screen.state == "ready"
    })
    .await;
    wait_until_async(Duration::from_secs(3), || async {
        app.tools_snapshot()
            .tools
            .iter()
            .any(|tool| tool.def.name == "run_script")
    })
    .await;

    let events_path = control_dir.join("events.log");
    let daemon_pid1: i32 = fs::read_to_string(&events_path)
        .expect("events log")
        .lines()
        .find_map(|line| {
            let rest = line.strip_prefix("daemon_start ")?;
            rest.split_whitespace()
                .find_map(|part| part.strip_prefix("pid=")?.parse::<i32>().ok())
        })
        .expect("daemon pid");

    send_frame(
        &mut ws,
        &call_frame_named(
            "m_test",
            "run:cmd",
            "bot_c198_cmd",
            Some("Sunny"),
            "run_exec",
            json!({"cmd": "slowcmd", "args": [], "cwd": project_path}),
        ),
    )
    .await;
    send_frame(
        &mut ws,
        &call_frame_named(
            "m_test",
            "run:codex",
            "bot_c198_codex",
            Some("Pip"),
            "agent_codex",
            json!({"task": "say hi", "cwd": project_path}),
        ),
    )
    .await;
    send_frame(
        &mut ws,
        &call_frame(
            "m_test",
            "run:screen",
            "sunny",
            "run_script",
            json!({"sleep_ms": 5000}),
        ),
    )
    .await;

    let deadline = Instant::now() + Duration::from_secs(5);
    while (!cmd_pid_path.exists() || !codex_pid_path.exists()) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(cmd_pid_path.exists(), "fake command did not start");
    assert!(codex_pid_path.exists(), "fake codex did not start");
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        let events = fs::read_to_string(&events_path).unwrap_or_default();
        if events.contains("tool_call run_script") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    wait_until_async(Duration::from_secs(3), || async {
        let snapshot = app.snapshot().await;
        snapshot.working_bots.contains(&"Sunny".to_string())
            && snapshot.working_bots.contains(&"Pip".to_string())
    })
    .await;

    let cmd_pid = read_pid_file(&cmd_pid_path);
    let codex_pid = read_pid_file(&codex_pid_path);
    assert!(pid_alive(cmd_pid));
    assert!(pid_alive(codex_pid));
    assert!(pid_alive(daemon_pid1));

    let stopped_at = Instant::now();
    app.stop().await.expect("stop");
    let results = wait_for_results(
        &mut ws,
        &["run:cmd", "run:codex", "run:screen"],
        Duration::from_secs(3),
    )
    .await;
    assert!(
        stopped_at.elapsed() < Duration::from_secs(3),
        "Stop did not end running calls promptly"
    );
    assert_eq!(
        results.len(),
        3,
        "expected stopped results for all in-flight calls: {results:?}"
    );
    for (id, status, error) in &results {
        assert_eq!(*status, ResultStatus::Cancelled, "call {id} was {status:?}");
        let message = error.as_deref().unwrap_or_default();
        assert!(
            message.contains("Stopped while running")
                && message.contains("partly finished")
                && !message.contains("was not run"),
            "call {id} error was {message:?}"
        );
    }
    wait_pid_dead(cmd_pid, "command grandchild").await;
    wait_pid_dead(codex_pid, "codex grandchild").await;
    wait_pid_dead(daemon_pid1, "fake screen driver daemon").await;
    let snapshot = app.snapshot().await;
    assert!(snapshot.paused);
    assert_eq!(snapshot.screen.state, "off");
    let activity_after_stop = app.recent_activity().expect("recent activity after stop");
    assert!(
        activity_after_stop
            .iter()
            .any(|item| item.result == "stopped"),
        "stopped calls should appear as stopped, not paused: {activity_after_stop:?}"
    );
    assert!(
        !activity_after_stop
            .iter()
            .any(|item| item.result == "paused"),
        "nothing was refused before start yet: {activity_after_stop:?}"
    );

    // Calls while paused get the paused result.
    send_frame(
        &mut ws,
        &call_frame(
            "m_test",
            "run:while-paused-cmd",
            "sunny",
            "run_exec",
            json!({"cmd": "slowcmd", "args": [], "cwd": project_path}),
        ),
    )
    .await;
    let paused_results =
        wait_for_results(&mut ws, &["run:while-paused-cmd"], Duration::from_secs(2)).await;
    assert_eq!(paused_results.len(), 1);
    assert_eq!(paused_results[0].1, ResultStatus::Paused);
    let paused_error = paused_results[0].2.as_deref().unwrap_or_default();
    assert!(
        paused_error.contains("refused before it started") && paused_error.contains("was not run"),
        "paused error was {paused_error:?}"
    );
    let activity = app.recent_activity().expect("recent activity");
    assert_eq!(
        activity.first().map(|item| item.result.as_str()),
        Some("paused"),
        "the refused-before-start call should appear as paused: {activity:?}"
    );
    assert!(
        activity.iter().any(|item| item.result == "stopped"),
        "the in-flight stop should remain visible as stopped: {activity:?}"
    );
    assert!(
        activity.iter().any(|item| item.bot == "Sunny"),
        "activity must show the Hub-provided bot name"
    );
    assert!(activity.iter().any(|item| item.bot == "Pip"));
    assert!(
        activity.iter().any(|item| item.bot == "sunny"),
        "activity must fall back to the bot id when no name is sent"
    );

    // Resume starts a fresh screen driver generation.
    app.resume().await.expect("resume");
    assert!(
        wait_for_status_paused(&mut ws, false, Duration::from_secs(2)).await,
        "node did not report resumed"
    );
    wait_until_async(Duration::from_secs(5), || async {
        app.snapshot().await.screen.state == "ready"
    })
    .await;
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut daemon_pids = Vec::new();
    while Instant::now() < deadline {
        daemon_pids = fs::read_to_string(&events_path)
            .unwrap_or_default()
            .lines()
            .filter_map(|line| {
                let rest = line.strip_prefix("daemon_start ")?;
                rest.split_whitespace()
                    .find_map(|part| part.strip_prefix("pid=")?.parse::<i32>().ok())
            })
            .collect();
        if daemon_pids.len() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        daemon_pids.len() >= 2,
        "resume must start a new driver generation"
    );
    let daemon_pid2 = *daemon_pids.last().expect("second daemon pid");
    assert!(pid_alive(daemon_pid2));

    // Quit stops a running command and the new driver too.
    fs::remove_file(&cmd_pid_path).expect("remove old pid file");
    send_frame(
        &mut ws,
        &call_frame(
            "m_test",
            "run:quit",
            "sunny",
            "run_exec",
            json!({"cmd": "slowcmd", "args": [], "cwd": project_path}),
        ),
    )
    .await;
    let deadline = Instant::now() + Duration::from_secs(5);
    while !cmd_pid_path.exists() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(cmd_pid_path.exists(), "command after resume did not start");
    let quit_cmd_pid = read_pid_file(&cmd_pid_path);
    assert!(pid_alive(quit_cmd_pid));

    app.shutdown().await;
    wait_pid_dead(quit_cmd_pid, "command after quit").await;
    wait_pid_dead(daemon_pid2, "fake screen driver daemon after quit").await;
}

#[tokio::test]
async fn each_setting_is_saved_by_atomic_writer_and_takes_effect() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("settings");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    write_script(&fake_bin.join("codex"), "#!/bin/sh\nexit 0\n");
    write_script(&fake_bin.join("claude"), "#!/bin/sh\nexit 0\n");

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let ws_port = listener.local_addr().expect("addr").port();
    write_pairing(
        &paths,
        &key_store,
        format!("ws://127.0.0.1:{ws_port}/ws/node"),
    );
    let autostart = FakeAutostart::new();
    let app = DesktopApp::new(test_config(
        paths.clone(),
        key_store,
        home,
        FakeRequester::granted(),
        Arc::clone(&autostart),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir.clone()),
    ));
    app.start().await.expect("start");
    let (_ws, _status) = accept_handshake(&listener, "m_test", "hub_main", "n_settings").await;

    let initial = app.snapshot().await;
    assert!(!initial.settings_broken);
    assert!(!initial.autostart_enabled);
    assert!(initial.codex_found);
    assert!(initial.claude_found);
    assert!(initial.settings.files.enabled);
    assert!(initial.settings.commands.enabled);
    assert!(!initial.settings.screen.enabled);
    assert!(
        !initial.settings.agents.codex
            && !initial.settings.agents.claude
            && !initial.settings.agents.antigravity
            && !initial.settings.agents.opencode
            && !initial.settings.agents.pi
    );
    assert!(
        paths.settings_path.is_file(),
        "fresh install must write settings.toml"
    );
    let default_names: Vec<String> = app
        .tools_snapshot()
        .tools
        .into_iter()
        .map(|tool| tool.def.name)
        .collect();
    for expected in ["fs_list", "fs_read", "fs_write", "run_exec"] {
        assert!(
            default_names.contains(&expected.to_string()),
            "defaults should include {expected}: {default_names:?}"
        );
    }
    assert!(!default_names.contains(&"agent_codex".to_string()));
    assert!(!default_names.contains(&"agent_claude".to_string()));

    // Screen on, Files on with a denied folder, Commands on with a denied name,
    // Codex on and Claude off.
    let first = Settings {
        limits: LimitsSettings { concurrency: 2 },
        screen: ScreenSettings { enabled: true },
        files: FilesSettings {
            enabled: true,
            deny: vec!["~/secrets".to_string()],
        },
        commands: CommandsSettings {
            enabled: true,
            deny: vec!["rm".to_string()],
            timeout_min: 15,
        },
        agents: AgentsSettings {
            codex: true,
            claude: false,
            timeout_min: 30,
            ..Default::default()
        },
    };
    app.save_settings(&first, false)
        .expect("save first settings");
    let stored = load_settings(&paths.settings_path);
    assert!(stored.valid);
    assert_eq!(stored.settings, first);
    let names: Vec<String> = app
        .tools_snapshot()
        .tools
        .into_iter()
        .map(|tool| tool.def.name)
        .collect();
    for expected in ["fs_list", "fs_read", "fs_write", "run_exec", "agent_codex"] {
        assert!(names.contains(&expected.to_string()), "{names:?}");
    }
    assert!(!names.contains(&"agent_claude".to_string()));
    wait_until_async(Duration::from_secs(5), || async {
        app.snapshot().await.screen.state == "ready"
    })
    .await;
    let events_path = control_dir.join("events.log");
    let daemon_pid: i32 = fs::read_to_string(&events_path)
        .expect("events log")
        .lines()
        .find_map(|line| {
            let rest = line.strip_prefix("daemon_start ")?;
            rest.split_whitespace()
                .find_map(|part| part.strip_prefix("pid=")?.parse::<i32>().ok())
        })
        .expect("daemon pid");

    // Files and Commands off; Claude on while Codex stays on.
    let second = Settings {
        files: FilesSettings {
            enabled: false,
            deny: vec!["~/secrets".to_string()],
        },
        commands: CommandsSettings {
            enabled: false,
            deny: vec!["rm".to_string()],
            timeout_min: 15,
        },
        agents: AgentsSettings {
            codex: true,
            claude: true,
            timeout_min: 30,
            ..Default::default()
        },
        ..first.clone()
    };
    app.save_settings(&second, false)
        .expect("save second settings");
    let stored = load_settings(&paths.settings_path);
    assert!(stored.valid);
    assert_eq!(stored.settings, second);
    let names: Vec<String> = app
        .tools_snapshot()
        .tools
        .into_iter()
        .map(|tool| tool.def.name)
        .collect();
    for absent in ["fs_list", "fs_read", "fs_write", "run_exec"] {
        assert!(!names.contains(&absent.to_string()), "{names:?}");
    }
    assert!(names.contains(&"agent_codex".to_string()));
    assert!(names.contains(&"agent_claude".to_string()));

    // Turn everything back off; the daemon stops too.
    let third = Settings::all_off();
    app.save_settings(&third, false).expect("save off settings");
    let stored = load_settings(&paths.settings_path);
    assert!(stored.valid);
    assert_eq!(stored.settings, third);
    assert!(app.tools_snapshot().tools.is_empty());
    wait_until_async(Duration::from_secs(5), || async {
        app.snapshot().await.screen.state == "off"
    })
    .await;
    wait_pid_dead(daemon_pid, "fake screen driver daemon after screen off").await;

    // Start at login is off by default and toggles through the injected manager.
    assert!(!app.snapshot().await.autostart_enabled);
    app.set_autostart(true).expect("enable autostart");
    assert!(app.snapshot().await.autostart_enabled);
    assert!(autostart.enabled.load(Ordering::SeqCst));
    app.set_autostart(false).expect("disable autostart");
    assert!(!app.snapshot().await.autostart_enabled);
    assert!(!autostart.enabled.load(Ordering::SeqCst));

    app.shutdown().await;
}

#[tokio::test]
async fn screen_permission_buttons_call_existing_request_functions_and_refresh() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("permissions");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let requester = FakeRequester::missing();
    requester.set_grant_on_request(true);
    let app = DesktopApp::new(test_config(
        paths,
        key_store,
        home,
        Arc::clone(&requester),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    app.start().await.expect("start unpaired");
    let initial = app.snapshot().await;
    assert!(initial.is_macos);
    assert!(!initial.permissions.accessibility);
    assert!(!initial.permissions.screen_recording);

    let after_ax = app
        .request_accessibility()
        .expect("accessibility request succeeds");
    assert!(after_ax.accessibility);
    assert_eq!(requester.accessibility_requests.load(Ordering::SeqCst), 1);
    let snap = app.snapshot().await;
    assert!(snap.permissions.accessibility);
    assert!(!snap.permissions.screen_recording);

    let after_sr = app
        .request_screen_recording()
        .expect("screen request succeeds");
    assert!(after_sr.screen_recording);
    assert_eq!(
        requester.screen_recording_requests.load(Ordering::SeqCst),
        1
    );
    let snap = app.snapshot().await;
    assert!(snap.permissions.accessibility && snap.permissions.screen_recording);

    // A request that grants on the spot does not need System Settings.
    assert!(requester.open_permission_requests().is_empty());

    let refreshed = app.refresh_permissions();
    assert!(refreshed.accessibility && refreshed.screen_recording);
    app.shutdown().await;
}

#[tokio::test]
async fn refused_permission_clicks_open_the_right_settings_page_every_time() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("permission-refused");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let requester = FakeRequester::missing();
    let app = DesktopApp::new(test_config(
        paths,
        key_store,
        home,
        Arc::clone(&requester),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    app.start().await.expect("start unpaired");

    let first = app
        .request_screen_recording()
        .expect("first request succeeds");
    assert!(!first.screen_recording);
    assert_eq!(
        requester.screen_recording_requests.load(Ordering::SeqCst),
        1
    );
    assert_eq!(
        requester.open_permission_requests(),
        vec![PermissionKind::ScreenRecording]
    );

    // macOS returns false silently after the first refusal; the next click
    // must still ask again and open the page again.
    let later = app
        .request_screen_recording()
        .expect("later request succeeds");
    assert!(!later.screen_recording);
    assert_eq!(
        requester.screen_recording_requests.load(Ordering::SeqCst),
        2
    );
    assert_eq!(
        requester.open_permission_requests(),
        vec![
            PermissionKind::ScreenRecording,
            PermissionKind::ScreenRecording
        ]
    );

    app.shutdown().await;
}

#[tokio::test]
async fn already_granted_permission_only_refreshes_without_prompting_or_settings() {
    let (_temp, paths, home, _project, fake_bin, control_dir) =
        create_paths("permission-already-granted");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let requester = FakeRequester::granted();
    let app = DesktopApp::new(test_config(
        paths,
        key_store,
        home,
        Arc::clone(&requester),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    app.start().await.expect("start unpaired");

    let snapshot = app
        .request_accessibility()
        .expect("already granted refresh succeeds");
    assert!(snapshot.accessibility && snapshot.screen_recording);
    assert_eq!(requester.accessibility_requests.load(Ordering::SeqCst), 0);
    assert_eq!(
        requester.screen_recording_requests.load(Ordering::SeqCst),
        0
    );
    assert!(requester.open_permission_requests().is_empty());

    app.shutdown().await;
}

#[tokio::test]
async fn settings_open_failure_names_the_page_to_open_by_hand() {
    let (_temp, paths, home, _project, fake_bin, control_dir) =
        create_paths("permission-settings-failure");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let requester = FakeRequester::missing();
    requester.set_open_permission_error(Some(
        "Could not open System Settings. Open System Settings → Privacy & Security → Accessibility yourself.",
    ));
    let app = DesktopApp::new(test_config(
        paths,
        key_store,
        home,
        Arc::clone(&requester),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    app.start().await.expect("start unpaired");

    let error = app
        .request_accessibility()
        .expect_err("a failed settings launch is reported");
    assert!(
        error.contains("Privacy & Security → Accessibility"),
        "{error}"
    );
    assert!(error.contains("yourself"), "{error}");
    assert_eq!(requester.accessibility_requests.load(Ordering::SeqCst), 1);
    assert_eq!(
        requester.open_permission_requests(),
        vec![PermissionKind::Accessibility]
    );

    app.shutdown().await;
}

#[tokio::test]
async fn both_permissions_go_one_at_a_time_and_refresh_after_returning() {
    let (_temp, paths, home, _project, fake_bin, control_dir) =
        create_paths("permission-both-missing");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let requester = FakeRequester::missing();
    let app = DesktopApp::new(test_config(
        paths,
        key_store,
        home,
        Arc::clone(&requester),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    app.start().await.expect("start unpaired");

    let accessibility = app
        .request_accessibility()
        .expect("accessibility request succeeds");
    assert!(!accessibility.accessibility);
    assert_eq!(
        requester.open_permission_requests(),
        vec![PermissionKind::Accessibility]
    );

    // The owner turns Accessibility on in System Settings and comes back;
    // Screen Recording is still off.
    requester.set(PermissionsSnapshot {
        accessibility: true,
        screen_recording: false,
        full_disk_access: true,
    });
    let returned = app.refresh_permissions();
    assert!(returned.accessibility);
    assert!(!returned.screen_recording);

    let screen = app
        .request_screen_recording()
        .expect("screen request succeeds");
    assert!(!screen.screen_recording);
    assert_eq!(
        requester.open_permission_requests(),
        vec![
            PermissionKind::Accessibility,
            PermissionKind::ScreenRecording
        ]
    );

    // Returning after the second switch turns both on without another click.
    requester.set(PermissionsSnapshot::granted());
    let returned = app.refresh_permissions();
    assert!(returned.accessibility && returned.screen_recording);

    app.shutdown().await;
}

#[tokio::test]
async fn full_disk_access_first_step_opens_settings_dismisses_and_continues_when_granted() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("fda");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let requester = FakeRequester::missing();
    let app = DesktopApp::new(test_config(
        paths.clone(),
        key_store.clone(),
        home.clone(),
        Arc::clone(&requester),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir.clone()),
    ));
    let initial = app.snapshot().await;
    assert!(initial.is_macos);
    assert!(!initial.permissions.full_disk_access);
    assert!(initial.show_full_disk_access_step);

    app.open_full_disk_access_settings()
        .expect("open System Settings call succeeds through the requester");
    assert_eq!(requester.open_fda_requests.load(Ordering::SeqCst), 1);

    // Returning to the window after granting continues by itself.
    requester.set_full_disk_access(true);
    let refreshed = app.refresh_permissions();
    assert!(refreshed.full_disk_access);
    let granted = app.snapshot().await;
    assert!(granted.permissions.full_disk_access);
    assert!(!granted.show_full_disk_access_step);
    assert_eq!(granted.permissions.accessibility, false);

    // Not now hides the first step without granting; the row still shows Missing.
    let requester2 = FakeRequester::missing();
    let app2 = DesktopApp::new(test_config(
        paths,
        key_store,
        home,
        Arc::clone(&requester2),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    let first = app2.snapshot().await;
    assert!(first.show_full_disk_access_step);
    app2.dismiss_full_disk_access_step();
    let dismissed = app2.snapshot().await;
    assert!(!dismissed.show_full_disk_access_step);
    assert!(!dismissed.permissions.full_disk_access);

    app2.reopen_app()
        .await
        .expect("reopen call succeeds through the requester");
    assert_eq!(requester2.reopen_requests.load(Ordering::SeqCst), 1);

    // A failed launch reaches the user as an error instead of exiting silently.
    requester2.set_reopen_error(Some(
        "Could not reopen tinybots: launch failed. Quit tinybots and open it again.",
    ));
    let err = app2
        .restart_app()
        .expect_err("a failed restart must be reported");
    assert!(err.contains("Could not reopen tinybots"), "{err}");

    app.shutdown().await;
    app2.shutdown().await;
}

#[tokio::test]
async fn fresh_install_writes_defaults_and_old_settings_convert_with_a_one_time_notice() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("convert-ui");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let make_app = || {
        DesktopApp::new(test_config(
            paths.clone(),
            key_store.clone(),
            home.clone(),
            FakeRequester::granted(),
            FakeAutostart::new(),
            FakePicker::new(),
            Some(default_search_path(&fake_bin)),
            ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
                .with_isolated_home_dir(control_dir.clone()),
        ))
    };

    // Fresh install writes defaults with Files and Commands on.
    let fresh = make_app();
    assert!(paths.settings_path.is_file());
    let snap = fresh.snapshot().await;
    assert!(!snap.settings_broken);
    assert!(snap.settings.files.enabled);
    assert!(snap.settings.commands.enabled);
    assert!(!snap.settings.screen.enabled);
    assert_eq!(snap.conversion_notice, None);
    fresh.shutdown().await;

    // Existing old-format file is backed up and converted once, with a
    // one-time notice in the settings window snapshot.
    let legacy = r#"[limits]
concurrency = 3

[screen]
enabled = true

[[folders]]
alias = "proj"
path = "/tmp/proj"
mode = "rw"

[run]
enabled = true
allow = ["git"]
timeout_min = 12

[agents]
codex = true
claude = false
timeout_min = 25
"#;
    fs::create_dir_all(&paths.config_dir).expect("config dir");
    fs::write(&paths.settings_path, legacy).expect("write old settings");
    let app = make_app();
    let first = app.snapshot().await;
    assert!(!first.settings_broken);
    assert!(first.settings.screen.enabled);
    assert!(first.settings.files.enabled);
    assert!(first.settings.commands.enabled);
    assert!(first.settings.commands.deny.is_empty());
    assert_eq!(first.settings.commands.timeout_min, 12);
    assert_eq!(first.settings.limits.concurrency, 3);
    assert!(first.settings.agents.codex);
    assert_eq!(first.settings.agents.timeout_min, 25);
    let notice = first.conversion_notice.expect("one-time conversion notice");
    assert!(
        notice.contains("Bots can now use all files and commands"),
        "{notice}"
    );
    assert!(
        notice.contains("old folder and command lists no longer apply"),
        "{notice}"
    );
    assert!(notice.contains("settings.toml.v1.bak"), "{notice}");
    assert!(paths.config_dir.join("settings.toml.v1.bak").is_file());
    let second = app.snapshot().await;
    assert_eq!(second.conversion_notice, None, "notice is shown only once");

    // A file that disappears while the app runs closes everything with a clear message.
    fs::remove_file(&paths.settings_path).expect("remove settings while running");
    let gone = app.snapshot().await;
    assert!(gone.settings_broken);
    assert_eq!(gone.settings, Settings::all_off());
    assert!(
        gone.settings_error
            .unwrap_or_default()
            .contains("not found"),
        "missing file needs a clear reason"
    );
    assert!(app.tools_snapshot().tools.is_empty());
    app.shutdown().await;
}

#[tokio::test]
async fn broken_settings_are_shown_closed_and_never_overwritten_without_confirmation() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("broken");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    fs::create_dir_all(&paths.config_dir).expect("config dir");
    let broken_text = "screen = [not valid toml\n";
    fs::write(&paths.settings_path, broken_text).expect("write broken settings");

    let make_app = || {
        DesktopApp::new(test_config(
            paths.clone(),
            key_store.clone(),
            home.clone(),
            FakeRequester::granted(),
            FakeAutostart::new(),
            FakePicker::new(),
            Some(default_search_path(&fake_bin)),
            ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
                .with_isolated_home_dir(control_dir.clone()),
        ))
    };
    let app = make_app();
    app.start().await.expect("start unpaired");
    let snapshot = app.snapshot().await;
    assert!(snapshot.settings_broken);
    assert!(snapshot.settings_error.is_some());
    assert_eq!(snapshot.settings, Settings::all_off());
    assert!(app.tools_snapshot().tools.is_empty());

    let desired = Settings {
        screen: ScreenSettings { enabled: true },
        ..Default::default()
    };
    let err = app
        .save_settings(&desired, false)
        .expect_err("broken file must not be overwritten without confirmation");
    assert!(err.starts_with(BROKEN_SETTINGS_PREFIX), "error was {err}");
    assert_eq!(
        fs::read_to_string(&paths.settings_path).expect("broken file still there"),
        broken_text
    );

    app.save_settings(&desired, true)
        .expect("confirmed overwrite");
    let snapshot = app.snapshot().await;
    assert!(!snapshot.settings_broken);
    assert!(snapshot.settings.screen.enabled);
    assert_eq!(load_settings(&paths.settings_path).settings, desired);

    // Break it again, then Reload reflects the file as it stands.
    fs::write(&paths.settings_path, broken_text).expect("break again");
    app.reload_settings();
    let snapshot = app.snapshot().await;
    assert!(snapshot.settings_broken);
    assert_eq!(snapshot.settings, Settings::all_off());

    // Fix it by hand and Reload shows the valid settings.
    write_settings_atomic(&paths.settings_path, &desired).expect("fix settings");
    app.reload_settings();
    let snapshot = app.snapshot().await;
    assert!(!snapshot.settings_broken);
    assert_eq!(snapshot.settings, desired);
    app.shutdown().await;
}

#[tokio::test]
async fn recent_activity_reads_newest_200_and_skips_damaged_lines() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("activity");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    fs::create_dir_all(&paths.config_dir).expect("config dir");
    let mut content = String::new();
    content.push_str("not json at all\n");
    for index in 0..205u64 {
        let record = AuditRecord {
            timestamp: 1000 + index,
            bot: format!("bot_{}", index % 3),
            origin: Origin::Chat,
            call_id: format!("run:{index}"),
            tool: format!("tool_{index}"),
            argument_summary: "{}".to_string(),
            local_decision: "allow".to_string(),
            result: if index % 2 == 0 {
                "ok"
            } else {
                "rejected_local"
            }
            .to_string(),
            duration_ms: index,
            error: None,
        };
        content.push_str(&serde_json::to_string(&record).expect("json"));
        content.push('\n');
        if index == 7 {
            content.push_str("{truncated line\n");
        }
    }
    content.push_str("{\"timestamp\":\"wrong type\"}\n");
    fs::write(&paths.audit_path, content).expect("write audit");

    let app = DesktopApp::new(test_config(
        paths,
        key_store,
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    let activity = app.recent_activity().expect("read activity");
    assert_eq!(activity.len(), 200);
    assert_eq!(activity[0].timestamp_ms, 1000 + 204);
    assert_eq!(activity[0].bot, "bot_0");
    assert_eq!(activity[0].tool, "tool_204");
    assert_eq!(activity[0].result, "ok");
    assert!(
        activity
            .windows(2)
            .all(|pair| pair[0].timestamp_ms > pair[1].timestamp_ms),
        "activity must be newest first"
    );
    assert_eq!(activity.last().expect("oldest kept").timestamp_ms, 1005);
    app.shutdown().await;
}

#[tokio::test]
async fn stop_stops_everything_even_when_pause_cannot_be_saved_and_resume_requires_file_removal() {
    use std::os::unix::fs::PermissionsExt;

    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("unwritable");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let settings = Settings {
        screen: ScreenSettings { enabled: true },
        ..Default::default()
    };
    write_settings_atomic(&paths.settings_path, &settings).expect("write settings");

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let ws_port = listener.local_addr().expect("addr").port();
    write_pairing(
        &paths,
        &key_store,
        format!("ws://127.0.0.1:{ws_port}/ws/node"),
    );

    let app = DesktopApp::new(test_config(
        paths.clone(),
        key_store,
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir.clone()),
    ));
    app.start().await.expect("start");
    let (mut ws, _status) = accept_handshake(&listener, "m_test", "hub_main", "n_unwritable").await;
    wait_until_async(Duration::from_secs(5), || async {
        app.snapshot().await.screen.state == "ready"
    })
    .await;
    let events_path = control_dir.join("events.log");
    let daemon_pid1 = *daemon_pids(&events_path).last().expect("daemon pid");

    let set_config_mode = |mode: u32| {
        let mut perms = fs::metadata(&paths.config_dir)
            .expect("config metadata")
            .permissions();
        perms.set_mode(mode);
        fs::set_permissions(&paths.config_dir, perms).expect("chmod config dir");
    };

    // Stop must stop the node and screen driver even when the pause file cannot be saved.
    set_config_mode(0o500);
    let err = app
        .stop()
        .await
        .expect_err("saving the pause state must fail in an unwritable folder");
    assert!(
        err.contains("Stopped everything on this computer"),
        "error was {err}"
    );
    assert!(
        err.contains("could not save the pause state"),
        "error was {err}"
    );
    assert!(!paths.paused_path.exists());
    let stopped = app.snapshot().await;
    assert!(stopped.paused);
    assert_eq!(stopped.tray_state, "paused");
    assert_eq!(stopped.screen.state, "off");
    assert!(
        wait_for_status_paused(&mut ws, true, Duration::from_secs(2)).await,
        "node must report paused even if saving the pause file failed"
    );
    wait_pid_dead(daemon_pid1, "fake screen driver daemon after failed save").await;

    // Save a real pause file, then make it impossible to remove. Resume must refuse to clear pause.
    set_config_mode(0o700);
    app.stop().await.expect("stop with writable folder");
    assert!(paths.paused_path.is_file());
    set_config_mode(0o500);
    let err = app
        .resume()
        .await
        .expect_err("resume must fail when the pause file cannot be removed");
    assert!(err.contains("stays paused"), "error was {err}");
    let still_paused = app.snapshot().await;
    assert!(still_paused.paused);
    assert_eq!(still_paused.tray_state, "paused");
    assert_eq!(still_paused.screen.state, "off");
    let deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let Some(frame) = recv_frame(&mut ws, remaining).await else {
            break;
        };
        if let Frame::Status { paused: false, .. } = frame {
            panic!("node reported resumed even though the pause file could not be removed");
        }
    }

    // After the folder is writable again, Resume works.
    set_config_mode(0o700);
    app.resume().await.expect("resume after fixing folder");
    assert!(!app.snapshot().await.paused);
    assert!(
        wait_for_status_paused(&mut ws, false, Duration::from_secs(2)).await,
        "node did not report resumed after fixing the pause file"
    );
    app.shutdown().await;
}

#[tokio::test]
async fn revocation_stops_node_and_driver_even_if_snapshot_clears_paired_first() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("revoked");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    let settings = Settings {
        screen: ScreenSettings { enabled: true },
        ..Default::default()
    };
    write_settings_atomic(&paths.settings_path, &settings).expect("write settings");

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let ws_port = listener.local_addr().expect("addr").port();
    write_pairing(
        &paths,
        &key_store,
        format!("ws://127.0.0.1:{ws_port}/ws/node"),
    );

    let key_store_dyn: Arc<dyn KeyStore> = key_store.clone();
    let app = DesktopApp::new(test_config(
        paths.clone(),
        key_store_dyn,
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir.clone()),
    ));
    app.start().await.expect("start");
    let (mut ws, _status) = accept_handshake(&listener, "m_test", "hub_main", "n_revoked").await;
    wait_until_async(Duration::from_secs(5), || async {
        app.snapshot().await.screen.state == "ready"
    })
    .await;
    let events_path = control_dir.join("events.log");
    let daemon_pid = *daemon_pids(&events_path).last().expect("daemon pid");

    send_frame(
        &mut ws,
        &Frame::Revoked {
            m: "m_test".to_string(),
        },
    )
    .await;

    // The settings window's snapshot can win the race and clear the paired flag
    // before the tray poller reconciles the revocation.
    wait_until_async(Duration::from_secs(3), || async {
        let snapshot = app.snapshot().await;
        !snapshot.connected && !snapshot.paired
    })
    .await;
    assert!(!paths.credentials_path.exists());
    assert!(
        pid_alive(daemon_pid),
        "driver is still up before reconciliation"
    );

    app.reconcile_revocation().await;
    assert!(!app.is_paired_now());
    wait_pid_dead(daemon_pid, "fake screen driver daemon after revocation").await;
    let snapshot = app.snapshot().await;
    assert!(!snapshot.paired);
    assert!(!snapshot.connected);
    assert_eq!(snapshot.screen.state, "off");
    assert!(key_store.load_private_key().expect("key").is_none());
    app.shutdown().await;
}

#[tokio::test]
async fn pending_key_read_does_not_block_state_and_stop_pause_shutdown_work() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("pending-key");
    let key = [11u8; 32];
    let store = FakeKeyStore::new(Some(key));
    store.set_blocking();
    write_credentials(&paths, "ws://127.0.0.1:9/ws/node".to_string());

    let app = Arc::new(DesktopApp::new(test_config(
        paths.clone(),
        store.clone(),
        home.clone(),
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir.clone()),
    )));
    let generation = app.begin_start().expect("prepare start");
    assert_eq!(
        store.load_count(),
        0,
        "start prep must not touch the key store"
    );
    let pending = tokio::time::timeout(Duration::from_millis(100), app.snapshot())
        .await
        .expect("window state must not block while key read is pending");
    assert!(
        pending.paired,
        "saved pairing stays visible while key pending"
    );
    assert_eq!(pending.key_status, "pending");
    assert_eq!(pending.tray_state, "offline");

    let finish_app = Arc::clone(&app);
    let finish = tokio::spawn(async move { finish_app.finish_key_attempt(generation).await });
    wait_until_async(Duration::from_secs(1), || async { store.load_count() >= 1 }).await;

    app.stop().await.expect("stop while key read pending");
    let stopped = app.snapshot().await;
    assert!(stopped.paused);
    assert_eq!(stopped.key_status, "pending");
    app.resume().await.expect("resume while key read pending");
    assert!(!app.snapshot().await.paused);
    app.stop().await.expect("pause again before key arrives");

    store.release_loads();
    tokio::time::timeout(Duration::from_secs(2), finish)
        .await
        .expect("finish timeout")
        .expect("finish join")
        .expect("finish ok");
    let ready = app.snapshot().await;
    assert!(ready.paired);
    assert_eq!(ready.key_status, "ready");
    assert!(
        ready.paused,
        "stop during pending keeps the started node paused"
    );
    app.shutdown().await;
}

#[tokio::test]
async fn shutdown_while_key_read_pending_returns_without_starting_node() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("shutdown-pending");
    let store = FakeKeyStore::new(Some([12u8; 32]));
    store.set_blocking();
    let ws_listener = TcpListener::bind("127.0.0.1:0").await.expect("ws listener");
    let ws_port = ws_listener.local_addr().expect("addr").port();
    write_credentials(&paths, format!("ws://127.0.0.1:{ws_port}/ws/node"));

    let app = Arc::new(DesktopApp::new(test_config(
        paths,
        store.clone(),
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    )));
    let generation = app.begin_start().expect("prepare start");
    let finish_app = Arc::clone(&app);
    let finish = tokio::spawn(async move { finish_app.finish_key_attempt(generation).await });
    wait_until_async(Duration::from_secs(1), || async { store.load_count() >= 1 }).await;

    tokio::time::timeout(Duration::from_millis(500), app.shutdown())
        .await
        .expect("shutdown must not wait for the blocked key read");
    store.release_loads();
    tokio::time::timeout(Duration::from_secs(2), finish)
        .await
        .expect("finish timeout")
        .expect("finish join")
        .expect("finish ok");
    let accepted = tokio::time::timeout(Duration::from_millis(150), ws_listener.accept()).await;
    assert!(
        accepted.is_err(),
        "the node must not start after shutdown invalidated the key read"
    );
}

#[tokio::test]
async fn denied_key_read_shows_unavailable_and_retries_only_on_request() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("denied-key");
    let store = FakeKeyStore::new(Some([21u8; 32]));
    store.set_denied(true);
    write_credentials(&paths, "ws://127.0.0.1:9/ws/node".to_string());
    let app = DesktopApp::new(test_config(
        paths,
        store.clone(),
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));

    app.start()
        .await
        .expect("denied key read keeps the app open");
    let unavailable = app.snapshot().await;
    assert!(unavailable.paired, "must not look silently unpaired");
    assert_eq!(unavailable.key_status, "unavailable");
    assert!(
        unavailable
            .key_error
            .unwrap_or_default()
            .contains("Could not read the saved pairing key"),
        "clear key error"
    );
    let loads = store.load_count();
    let _ = app.snapshot().await;
    let _ = app.snapshot().await;
    let _ = app.tray_model();
    assert_eq!(store.load_count(), loads, "snapshots must not re-prompt");

    let still_denied = app.retry_key().await;
    assert_eq!(still_denied.key_status, "unavailable");
    assert_eq!(store.load_count(), loads + 1);

    store.set_denied(false);
    let ready = app.retry_key().await;
    assert!(ready.paired);
    assert_eq!(ready.key_status, "ready");
    assert_eq!(store.load_count(), loads + 2);
    app.shutdown().await;
}

#[tokio::test]
async fn unpair_after_denial_clears_local_state_and_repair_uses_the_new_key() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("repair-denied");
    let old_key = [41u8; 32];
    let old_pubkey = NodeIdentity::from_private_bytes(&old_key).pubkey_b64url();
    let primary = FakeKeyStore::new(Some(old_key));
    primary.set_denied(true);
    let fallback_path = paths.config_dir.join("node.key");
    let key_store: Arc<dyn KeyStore> = Arc::new(FallbackKeyStore::new(
        primary.clone(),
        Arc::new(FileKeyStore::new(&fallback_path)),
    ));
    write_credentials(&paths, "ws://127.0.0.1:9/ws/node".to_string());

    let app = DesktopApp::new(test_config(
        paths.clone(),
        Arc::clone(&key_store),
        home.clone(),
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir.clone()),
    ));
    app.start().await.expect("start denied");
    let denied = app.snapshot().await;
    assert!(denied.paired);
    assert_eq!(denied.key_status, "unavailable");

    app.unpair().await.expect("unpair works after denial");
    assert!(!app.is_paired_now());
    assert!(!paths.credentials_path.exists());
    assert!(!fallback_path.exists());
    assert_eq!(primary.key_snapshot(), Some(old_key));

    let (base_url, request_rx, task) = spawn_pair_server(
        200,
        json!({
            "machine_id": "m_repaired",
            "hub_id": "hub_main",
            "name": "testhost",
            "ws_url": "ws://127.0.0.1:9/ws/node"
        })
        .to_string(),
    )
    .await;
    app.pair(&base_url, "K7M9-Q2X4-8RTV")
        .await
        .expect("re-pair while keychain denied falls back to file key");
    let request = tokio::time::timeout(Duration::from_secs(2), request_rx)
        .await
        .expect("request timeout")
        .expect("request");
    let new_pubkey = request["pubkey"].as_str().expect("pubkey").to_string();
    assert_ne!(new_pubkey, old_pubkey);
    task.await.expect("pair server");
    assert!(fallback_path.exists());
    assert_eq!(
        primary.key_snapshot(),
        Some(old_key),
        "old keychain key coexists with the new file key"
    );

    // Later launch with keychain allowed must use the current pairing's key.
    primary.set_denied(false);
    let loaded = key_store.load_private_key().expect("load").expect("key");
    assert_eq!(
        NodeIdentity::from_private_bytes(&loaded).pubkey_b64url(),
        new_pubkey,
        "must not return the old keychain key"
    );
    app.shutdown().await;

    let restarted = DesktopApp::new(test_config(
        paths,
        Arc::clone(&key_store),
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    restarted.start().await.expect("restart after re-pair");
    let ready = restarted.snapshot().await;
    assert!(ready.paired);
    assert_eq!(ready.key_status, "ready");
    restarted.shutdown().await;
}

#[tokio::test]
async fn existing_keychain_install_keeps_pairing_without_migration_or_double_read() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("old-install");
    let key = [55u8; 32];
    let primary = FakeKeyStore::new(Some(key));
    let fallback_path = paths.config_dir.join("node.key");
    let key_store: Arc<dyn KeyStore> = Arc::new(FallbackKeyStore::new(
        primary.clone(),
        Arc::new(FileKeyStore::new(&fallback_path)),
    ));
    write_credentials(&paths, "ws://127.0.0.1:9/ws/node".to_string());

    let app = DesktopApp::new(test_config(
        paths,
        Arc::clone(&key_store),
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    ));
    app.start().await.expect("old install starts");
    let snap = app.snapshot().await;
    assert!(snap.paired);
    assert_eq!(snap.key_status, "ready");
    assert_eq!(snap.machine_id.as_deref(), Some("m_test"));
    assert!(!fallback_path.exists(), "no migration to the file store");
    assert_eq!(
        primary.load_count(),
        1,
        "start reads the key once, not twice"
    );
    assert_eq!(primary.key_snapshot(), Some(key));
    app.shutdown().await;
}

#[tokio::test]
async fn unpair_with_blocking_delete_clears_credentials_keeps_stop_working_and_orders_repair() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("blocking-unpair");
    let old_key = [61u8; 32];
    let store = FakeKeyStore::new(Some(old_key));
    write_credentials(&paths, "ws://127.0.0.1:9/ws/node".to_string());
    let app = Arc::new(DesktopApp::new(test_config(
        paths.clone(),
        store.clone(),
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    )));
    app.start().await.expect("start paired");
    assert!(app.snapshot().await.paired);

    store.set_blocking_deletes();
    let unpair_app = Arc::clone(&app);
    let unpair_task = tokio::spawn(async move { unpair_app.unpair().await });
    wait_until_async(Duration::from_secs(1), || async {
        store.delete_count() >= 1
    })
    .await;
    assert!(
        !paths.credentials_path.exists(),
        "credentials must be removed before waiting on keychain delete"
    );
    let unpaired = app.snapshot().await;
    assert!(!unpaired.paired);
    assert_eq!(unpaired.key_status, "ready");

    // Stop works while Unpair is still waiting on the keychain.
    app.stop()
        .await
        .expect("stop works while unpair waits on keychain");
    assert!(app.snapshot().await.paused);

    // Start a re-pair while the old delete is still blocked. The store must be
    // ordered after the delete, so the late delete cannot remove the new key.
    let (base_url, request_rx, pair_server) = spawn_pair_server(
        200,
        json!({
            "machine_id": "m_after_unpair",
            "hub_id": "hub_main",
            "name": "testhost",
            "ws_url": "ws://127.0.0.1:9/ws/node"
        })
        .to_string(),
    )
    .await;
    let pair_app = Arc::clone(&app);
    let pair_task = tokio::spawn(async move { pair_app.pair(&base_url, "K7M9-Q2X4-8RTV").await });
    let request = tokio::time::timeout(Duration::from_secs(2), request_rx)
        .await
        .expect("request timeout")
        .expect("request");
    assert_eq!(request["code"], "K7M9Q2X48RTV");
    pair_server.await.expect("pair server");
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(
        store.key_snapshot(),
        Some(old_key),
        "new key must wait for the earlier delete"
    );

    store.release_deletes();
    tokio::time::timeout(Duration::from_secs(2), unpair_task)
        .await
        .expect("unpair timeout")
        .expect("unpair join")
        .expect("unpair ok");
    tokio::time::timeout(Duration::from_secs(2), pair_task)
        .await
        .expect("pair timeout")
        .expect("pair join")
        .expect("pair ok");
    let new_key = store
        .key_snapshot()
        .expect("new key kept after late delete");
    assert_ne!(new_key, old_key);
    assert!(paths.credentials_path.is_file());
    let paired = app.snapshot().await;
    assert!(paired.paired);
    assert_eq!(paired.key_status, "ready");
    app.shutdown().await;
}

#[tokio::test(flavor = "current_thread")]
async fn stale_key_attempt_does_not_stop_newer_node() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("stale-attempt");
    let store = FakeKeyStore::new(Some([71u8; 32]));
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listener");
    let ws_port = listener.local_addr().expect("addr").port();
    write_credentials(&paths, format!("ws://127.0.0.1:{ws_port}/ws/node"));
    let app = Arc::new(DesktopApp::new(test_config(
        paths,
        store.clone(),
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir),
    )));
    app.start().await.expect("initial start");

    // Hold the first connection before the challenge so stopping that node
    // waits inside its handshake.
    let (held_old_tcp, _) = tokio::time::timeout(Duration::from_secs(2), listener.accept())
        .await
        .expect("old node connect timeout")
        .expect("old node connect");

    store.arm_blocking_load();
    let stale_generation = app.begin_start().expect("stale start prep");
    let stale_app = Arc::clone(&app);
    let stale_finish =
        tokio::spawn(async move { stale_app.finish_key_attempt(stale_generation).await });
    wait_until_async(Duration::from_secs(1), || async { store.load_count() >= 2 }).await;
    store.release_loads();
    // Wait until the stale attempt has taken the old node and is blocked
    // stopping it, leaving the node slot empty.
    wait_until_async(Duration::from_secs(1), || async { !app.is_node_running() }).await;

    // A newer start installs a new node and completes its handshake.
    app.start().await.expect("newer start");
    let (mut newer_ws, status) =
        accept_handshake(&listener, "m_test", "hub_main", "nonce_newer").await;
    match status {
        Frame::Status { paused, .. } => assert!(!paused),
        other => panic!("expected status, got {other:?}"),
    }
    wait_until_async(Duration::from_secs(2), || async {
        app.snapshot().await.connected
    })
    .await;

    // Unblock the old node so the stale attempt finishes its stop and reaches
    // its install check.
    drop(held_old_tcp);
    tokio::time::timeout(Duration::from_secs(2), stale_finish)
        .await
        .expect("stale finish timeout")
        .expect("stale finish join")
        .expect("stale finish ok");
    tokio::time::sleep(Duration::from_millis(80)).await;

    let snap = app.snapshot().await;
    assert!(snap.connected, "stale attempt must not stop the newer node");
    let ping = Frame::Ping { ts: Some(1) };
    send_frame(&mut newer_ws, &ping).await;
    let pong = tokio::time::timeout(Duration::from_secs(2), newer_ws.next())
        .await
        .expect("newer node pong timeout")
        .expect("newer node stream ended")
        .expect("newer node stream error");
    let Message::Text(text) = pong else {
        panic!("expected pong text frame, got {pong:?}");
    };
    let pong = Frame::from_json_str(&text).expect("pong frame");
    assert!(
        matches!(pong, Frame::Pong { .. }),
        "newer node connection must stay alive, got {pong:?}"
    );
    app.shutdown().await;
}

// ---- tray "Open tinybots" and bot activity notices (v7 §5.1) ----

fn write_credentials_with_hub(paths: &AppPaths, hub_url: &str, ws_url: String) {
    let credentials = PairedCredentials {
        machine_id: "m_test".to_string(),
        hub_id: "hub_main".to_string(),
        hub_url: hub_url.to_string(),
        ws_url,
        hostname: "testhost".to_string(),
    };
    fs::create_dir_all(&paths.config_dir).expect("config dir");
    fs::write(
        &paths.credentials_path,
        serde_json::to_vec_pretty(&credentials).expect("credentials json"),
    )
    .expect("write credentials");
}

#[tokio::test]
async fn open_tinybot_item_follows_pairing_and_the_saved_hub_address() {
    let (_temp, paths, home, _project, fake_bin, control_dir) = create_paths("open-hub");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    write_pairing(&paths, &key_store, "ws://127.0.0.1:9/ws/node".to_string());
    let make_config = |opener: Arc<FakeUrlOpener>| {
        test_config_with(
            paths.clone(),
            key_store.clone(),
            home.clone(),
            FakeRequester::granted(),
            FakeAutostart::new(),
            FakePicker::new(),
            Some(default_search_path(&fake_bin)),
            ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
                .with_isolated_home_dir(control_dir.clone()),
            Arc::new(NoopNotifier),
            opener,
        )
    };

    // Paired with the saved address: the item is enabled and opens that address.
    let opener = Arc::new(FakeUrlOpener::default());
    let app = DesktopApp::new(make_config(Arc::clone(&opener)));
    app.begin_start().expect("begin start");
    let model = app.tray_model();
    assert!(
        model.open_enabled,
        "paired machine must offer Open tinybots"
    );
    app.open_hub_url().expect("open saved hub address");
    assert_eq!(opener.opened(), vec!["http://127.0.0.1:9/".to_string()]);

    // A browser that cannot start reports back instead of being swallowed.
    opener.set_error(Some("no browser is available"));
    let err = app.open_hub_url().expect_err("opener failure is reported");
    assert!(err.contains("no browser is available"), "{err}");
    opener.set_error(None);

    // An unpaired computer has no address to open and a disabled item.
    fs::remove_file(&paths.credentials_path).expect("remove credentials");
    let unpaired = DesktopApp::new(make_config(Arc::clone(&opener)));
    unpaired.begin_start().expect("begin start");
    assert!(!unpaired.tray_model().open_enabled);
    let err = unpaired.open_hub_url().expect_err("must refuse");
    assert!(err.contains("not paired"), "{err}");

    // A hand-edited address that is not a plain http(s) URL is refused.
    write_credentials_with_hub(
        &paths,
        "javascript:alert(1)",
        "ws://127.0.0.1:9/ws/node".into(),
    );
    let broken = DesktopApp::new(make_config(Arc::clone(&opener)));
    broken.begin_start().expect("begin start");
    assert!(!broken.tray_model().open_enabled);
    let err = broken.open_hub_url().expect_err("must refuse");
    assert!(err.contains("not a valid http(s) address"), "{err}");
    assert_eq!(
        opener.opened().len(),
        1,
        "no browser may be started for a bad address"
    );
    unpaired.shutdown().await;
}

#[tokio::test]
async fn the_first_allowed_call_raises_one_bot_activity_notice() {
    let (_temp, paths, home, project, fake_bin, control_dir) = create_paths("activity-notice");
    let key_store = Arc::new(FileKeyStore::new(paths.config_dir.join("node.key")));
    write_settings_atomic(&paths.settings_path, &Settings::default()).expect("write settings");
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
    let ws_port = listener.local_addr().expect("addr").port();
    write_pairing(
        &paths,
        &key_store,
        format!("ws://127.0.0.1:{ws_port}/ws/node"),
    );
    let notifier = Arc::new(RecordingNotifier::default());
    let app = DesktopApp::new(test_config_with(
        paths.clone(),
        key_store,
        home,
        FakeRequester::granted(),
        FakeAutostart::new(),
        FakePicker::new(),
        Some(default_search_path(&fake_bin)),
        ScreenHostConfig::new(None, "ai.letsopen.tinybots.test")
            .with_isolated_home_dir(control_dir.clone()),
        Arc::clone(&notifier) as Arc<dyn Notifier>,
        Arc::new(FakeUrlOpener::default()),
    ));
    app.start().await.expect("start");
    let (mut ws, _status) = accept_handshake(&listener, "m_test", "hub_main", "n_notice").await;

    send_frame(
        &mut ws,
        &call_frame_named(
            "m_test",
            "run:first",
            "bot_pip",
            Some("Pip"),
            "fs_write",
            json!({"path": project.join("first.txt").to_string_lossy(), "content": "one"}),
        ),
    )
    .await;
    let results = wait_for_results(&mut ws, &["run:first"], Duration::from_secs(3)).await;
    assert_eq!(results[0].1, ResultStatus::Ok, "first call: {results:?}");
    let notices = notifier.notices();
    assert_eq!(notices.len(), 1, "one notice after the first call");
    assert_eq!(notices[0].title, "tinybots");
    assert_eq!(notices[0].body, "Pip is using this computer");

    // A second call inside the idle window stays quiet.
    send_frame(
        &mut ws,
        &call_frame_named(
            "m_test",
            "run:second",
            "bot_sunny",
            Some("Sunny"),
            "fs_write",
            json!({"path": project.join("second.txt").to_string_lossy(), "content": "two"}),
        ),
    )
    .await;
    let results = wait_for_results(&mut ws, &["run:second"], Duration::from_secs(3)).await;
    assert_eq!(results[0].1, ResultStatus::Ok, "second call: {results:?}");
    assert_eq!(notifier.notices().len(), 1, "one notice per idle period");
    app.shutdown().await;
}
