//! Desktop app state and behavior behind the thin Tauri commands.
//!
//! One `DesktopApp` owns the live permission engine, native and screen
//! executors, embedded cua host, node handle, per-machine pause state, settings
//! writer, recent activity reader and login-item switch. Everything here is
//! testable with temporary directories, a file key store, fake Hub and a fake
//! `cua-driver`.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use serde::Serialize;
use tinybots_protocol::Platform;

use crate::NODE_VERSION;
use crate::audit::AuditLog;
use crate::autostart::{Autostart, system_autostart};
use crate::client::BotPresence;
use crate::client::NodeMetrics;
use crate::clock::{Clock, SystemClock};
use crate::executor::ToolExecutor;
use crate::executors::{AppExecutor, LocalExecutor};
use crate::hub_open::{UrlOpener, safe_hub_url, system_url_opener};
#[cfg(not(feature = "e2e-isolation"))]
use crate::identity::system_key_store;
use crate::identity::{KeyStore, NodeIdentity};
use crate::notify::{
    ACTIVITY_NOTICE_TITLE, ActivityNotice, ActivityNotifier, Notifier, system_notifier,
};
use crate::pairing::{
    PairingError, PairingManager, is_valid_pairing_code, normalize_pairing_code,
    read_credentials_file,
};
use crate::permissions::engine::default_home_dir;
use crate::permissions::settings::{
    Settings, SettingsWriteError, ensure_settings_at_startup, load_settings, write_settings_atomic,
};
use crate::permissions::{EngineOptions, PermissionEngine};
use crate::picker::{FolderPicker, system_folder_picker};
use crate::policy::LocalPolicy;
use crate::proxy::{ProxyMode, is_loopback_host};
use crate::remote_update::UpdateLink;
use crate::screen::{
    PermissionRequester, PermissionsSnapshot, ScreenExecutor, ScreenHost, ScreenHostConfig,
    ScreenState,
};
use crate::service::{DesktopNodeHandle, ServiceConfig};
use crate::tray::{TrayModel, build_tray_model};

pub const BROKEN_SETTINGS_PREFIX: &str = "broken_settings:";
pub const ACTIVITY_LIMIT: usize = 200;
#[cfg(target_os = "windows")]
pub const THIRD_PARTY_NOTICES: &str = include_str!("../packaging/windows/THIRD_PARTY_NOTICES.md");
#[cfg(target_os = "linux")]
pub const THIRD_PARTY_NOTICES: &str = include_str!("../packaging/linux/THIRD_PARTY_NOTICES.md");
#[cfg(not(any(target_os = "windows", target_os = "linux")))]
pub const THIRD_PARTY_NOTICES: &str = include_str!("../THIRD_PARTY_NOTICES.md");
pub const UNPAIR_CONFIRMATION: &str = "Unpair this computer? tinybots will stop the node and remove its local credentials. Also remove this computer in the tinybots web app; otherwise it will stay listed there.";

/// A test copy that pairs with the real Hub looks like this computer's own
/// pairing there, so the owner may remove the installed app's entry instead.
pub const TEST_BUILD_PAIRING_REFUSED: &str = "This is a test copy of tinybots, so it cannot pair with your Hub. Close it and pair from the installed tinybots app.";

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub config_dir: PathBuf,
    pub settings_path: PathBuf,
    pub credentials_path: PathBuf,
    pub audit_path: PathBuf,
    pub paused_path: PathBuf,
}

impl AppPaths {
    pub fn in_dir(config_dir: impl Into<PathBuf>) -> Self {
        let config_dir = config_dir.into();
        Self {
            settings_path: config_dir.join("settings.toml"),
            credentials_path: config_dir.join("credentials.json"),
            audit_path: config_dir.join("audit.jsonl"),
            paused_path: config_dir.join("paused"),
            config_dir,
        }
    }

    pub fn system() -> Self {
        #[cfg(feature = "e2e-isolation")]
        {
            let dir = e2e_data_dir();
            return Self::in_dir(dir);
        }
        #[cfg(not(feature = "e2e-isolation"))]
        {
            let settings = crate::permissions::default_settings_path()
                .unwrap_or_else(|| PathBuf::from("settings.toml"));
            let dir = settings
                .parent()
                .filter(|parent| !parent.as_os_str().is_empty())
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("."));
            let mut paths = Self::in_dir(dir);
            paths.settings_path = settings;
            paths
        }
    }

    pub fn fallback_key_path(&self) -> PathBuf {
        self.config_dir.join("node.key")
    }

    pub fn instance_path(&self) -> PathBuf {
        self.config_dir.join("instance.port")
    }
}

pub struct DesktopAppConfig {
    pub paths: AppPaths,
    pub key_store: Arc<dyn KeyStore>,
    pub audit_clock: Arc<dyn Clock>,
    pub home_dir: Option<PathBuf>,
    pub start_settings_watcher: bool,
    pub program_search_path: Option<OsString>,
    pub screen_host_config: ScreenHostConfig,
    pub permission_requester: Option<Arc<dyn PermissionRequester>>,
    pub autostart: Arc<dyn Autostart>,
    pub folder_picker: Arc<dyn FolderPicker>,
    /// Shows the "a bot is using this computer" notice. Tests inject a fake.
    pub notifier: Arc<dyn Notifier>,
    /// Opens the paired Hub address in the default browser. Tests inject a fake.
    pub url_opener: Arc<dyn UrlOpener>,
    pub platform: Platform,
    pub proxy_mode: ProxyMode,
    pub hostname: Option<String>,
    /// An isolated copy for end-to-end tests. It is labelled in the window and
    /// menu, and pairs only with a Hub on this computer.
    pub test_build: bool,
}

#[cfg(feature = "e2e-isolation")]
fn e2e_data_dir() -> PathBuf {
    std::env::var_os("TINYBOTS_E2E_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp/tinybots-e2e-data"))
}

impl DesktopAppConfig {
    /// Production configuration using this computer's standard app-data path,
    /// OS keychain with 0600 file fallback, system picker and login item.
    pub fn system() -> Self {
        let paths = AppPaths::system();
        let key_store: Arc<dyn KeyStore> = {
            #[cfg(feature = "e2e-isolation")]
            {
                Arc::new(crate::identity::FileKeyStore::new(
                    paths.fallback_key_path(),
                ))
            }
            #[cfg(not(feature = "e2e-isolation"))]
            {
                system_key_store(paths.fallback_key_path())
            }
        };
        Self {
            paths,
            key_store,
            audit_clock: Arc::new(SystemClock),
            home_dir: default_home_dir(),
            start_settings_watcher: true,
            program_search_path: None,
            screen_host_config: ScreenHostConfig::default(),
            permission_requester: None,
            autostart: system_autostart(),
            folder_picker: system_folder_picker(),
            notifier: system_notifier(),
            url_opener: system_url_opener(),
            platform: crate::current_platform(),
            proxy_mode: ProxyMode::Auto,
            hostname: None,
            test_build: crate::IS_TEST_BUILD,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PermissionsView {
    pub accessibility: bool,
    pub screen_recording: bool,
    pub full_disk_access: bool,
}

impl From<PermissionsSnapshot> for PermissionsView {
    fn from(value: PermissionsSnapshot) -> Self {
        Self {
            accessibility: value.accessibility,
            screen_recording: value.screen_recording,
            full_disk_access: value.full_disk_access,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ScreenView {
    pub state: String,
    pub reason: Option<String>,
    pub driver_problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ActivityItem {
    pub timestamp_ms: u64,
    pub bot: String,
    pub tool: String,
    pub result: String,
    pub error: Option<String>,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AboutInfo {
    pub version: String,
    pub notices: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppSnapshot {
    pub version: String,
    pub platform: String,
    pub is_macos: bool,
    pub paired: bool,
    pub key_status: String,
    pub key_error: Option<String>,
    pub connected: bool,
    pub paused: bool,
    pub working_bots: Vec<String>,
    pub tray_state: String,
    pub tray_text: String,
    pub tray_detail: Option<String>,
    pub hub_address: Option<String>,
    pub machine_id: Option<String>,
    pub hostname: Option<String>,
    pub settings: Settings,
    pub settings_broken: bool,
    pub settings_error: Option<String>,
    pub conversion_notice: Option<String>,
    pub screen: ScreenView,
    pub permissions: PermissionsView,
    pub show_full_disk_access_step: bool,
    pub codex_found: bool,
    pub claude_found: bool,
    pub antigravity_found: bool,
    pub opencode_found: bool,
    pub pi_found: bool,
    pub autostart_enabled: bool,
    pub test_build: bool,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum KeyReadState {
    Ready,
    Pending,
    Unavailable(String),
}

pub struct DesktopApp {
    paths: AppPaths,
    key_store: Arc<dyn KeyStore>,
    clock: Arc<dyn Clock>,
    engine: Arc<PermissionEngine>,
    native: Arc<LocalExecutor>,
    screen_host: Arc<ScreenHost>,
    app_executor: Arc<dyn ToolExecutor>,
    audit: Arc<AuditLog>,
    paused: AtomicBool,
    paired: AtomicBool,
    node: StdMutex<Option<DesktopNodeHandle>>,
    platform: Platform,
    proxy_mode: ProxyMode,
    hostname: Option<String>,
    test_build: bool,
    autostart: Arc<dyn Autostart>,
    folder_picker: Arc<dyn FolderPicker>,
    notices: Arc<ActivityNotifier>,
    notifier: Arc<dyn Notifier>,
    update_link: Arc<UpdateLink>,
    url_opener: Arc<dyn UrlOpener>,
    conversion_notice: StdMutex<Option<String>>,
    fda_step_dismissed: AtomicBool,
    shutdown_started: AtomicBool,
    key_generation: AtomicU64,
    key_state: StdMutex<KeyReadState>,
    key_ops: tokio::sync::Mutex<()>,
}

impl DesktopApp {
    pub fn new(config: DesktopAppConfig) -> Self {
        let conversion_notice = match ensure_settings_at_startup(&config.paths.settings_path) {
            Ok(notice) => notice,
            Err(err) => {
                eprintln!("could not prepare settings.toml: {err}");
                None
            }
        };
        let mut engine_options =
            EngineOptions::new(&config.paths.settings_path).with_home_dir(config.home_dir.clone());
        if !config.start_settings_watcher {
            engine_options = engine_options.without_watcher();
        }
        let engine = Arc::new(PermissionEngine::with_options(engine_options));
        let native = Arc::new(match &config.program_search_path {
            Some(path) => LocalExecutor::from_engine_with_search_path(&engine, path.clone()),
            None => LocalExecutor::from_engine(&engine),
        });
        let screen_host = match &config.permission_requester {
            Some(requester) => ScreenHost::with_permission_requester(
                Arc::clone(&engine),
                config.screen_host_config.clone(),
                Arc::clone(requester),
            ),
            None => ScreenHost::new(Arc::clone(&engine), config.screen_host_config.clone()),
        };
        let native_executor: Arc<dyn ToolExecutor> = native.clone();
        let screen_executor: Arc<dyn ToolExecutor> = ScreenExecutor::new(Arc::clone(&screen_host));
        let app_executor: Arc<dyn ToolExecutor> =
            Arc::new(AppExecutor::new(native_executor, screen_executor));
        let audit = Arc::new(AuditLog::new(
            config.paths.audit_path.clone(),
            config.audit_clock.clone(),
        ));
        let paused = read_paused_file(&config.paths.paused_path);
        let notices = Arc::new(ActivityNotifier::new(
            Arc::clone(&config.audit_clock),
            Arc::clone(&config.notifier),
        ));
        Self {
            paths: config.paths,
            key_store: config.key_store,
            clock: config.audit_clock,
            engine,
            native,
            screen_host,
            app_executor,
            audit,
            paused: AtomicBool::new(paused),
            paired: AtomicBool::new(false),
            node: StdMutex::new(None),
            platform: config.platform,
            proxy_mode: config.proxy_mode,
            hostname: config.hostname,
            test_build: config.test_build,
            autostart: config.autostart,
            folder_picker: config.folder_picker,
            notices,
            notifier: config.notifier,
            update_link: Arc::default(),
            url_opener: config.url_opener,
            conversion_notice: StdMutex::new(conversion_notice),
            fda_step_dismissed: AtomicBool::new(false),
            shutdown_started: AtomicBool::new(false),
            key_generation: AtomicU64::new(0),
            key_state: StdMutex::new(KeyReadState::Ready),
            key_ops: tokio::sync::Mutex::new(()),
        }
    }

    pub fn system() -> Self {
        Self::new(DesktopAppConfig::system())
    }

    /// Where web-started update requests arrive and progress is reported.
    pub fn update_link(&self) -> Arc<UpdateLink> {
        Arc::clone(&self.update_link)
    }

    /// Where a failed install is noted across the relaunch.
    pub fn update_failure_path(&self) -> PathBuf {
        self.paths.config_dir.join("update-failure.json")
    }

    /// Tell the person at this computer that the web app started an update.
    pub fn notify_remote_update(&self) {
        self.notifier.notify(&ActivityNotice {
            title: ACTIVITY_NOTICE_TITLE.to_string(),
            body: "An update was started from the tinybots web app.".to_string(),
        });
    }

    pub fn paths(&self) -> &AppPaths {
        &self.paths
    }

    fn set_key_state(&self, state: KeyReadState) {
        *self
            .key_state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = state;
    }

    fn key_state(&self) -> KeyReadState {
        self.key_state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn next_key_generation(&self) -> u64 {
        self.key_generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Prepare start-up without touching the key store. The window can appear
    /// immediately in the pending state; `finish_key_attempt` runs the blocking
    /// key read off the UI thread.
    pub fn begin_start(&self) -> Result<u64, String> {
        self.shutdown_started.store(false, Ordering::SeqCst);
        let paused = read_paused_file(&self.paths.paused_path);
        self.paused.store(paused, Ordering::SeqCst);
        self.screen_host.set_paused(paused);
        let generation = self.next_key_generation();
        match read_credentials_file(&self.paths.credentials_path) {
            Ok(Some(_)) => {
                self.paired.store(true, Ordering::SeqCst);
                self.set_key_state(KeyReadState::Pending);
                Ok(generation)
            }
            Ok(None) => {
                self.paired.store(false, Ordering::SeqCst);
                self.set_key_state(KeyReadState::Ready);
                Ok(generation)
            }
            Err(err) => {
                self.paired.store(false, Ordering::SeqCst);
                let message = format!("could not read local pairing: {err}");
                self.set_key_state(KeyReadState::Unavailable(message.clone()));
                Err(message)
            }
        }
    }

    /// App start-up: restore the persisted pause state, start the node and
    /// embedded cua host when this computer is paired. The key read is handed
    /// to a blocking worker so it cannot block the window or UI thread.
    pub async fn start(&self) -> Result<(), String> {
        let generation = self.begin_start()?;
        self.finish_key_attempt(generation).await
    }

    /// Complete a start-up or retry key read on a blocking worker, then start
    /// the node if this attempt is still current.
    pub async fn finish_key_attempt(&self, generation: u64) -> Result<(), String> {
        if self.key_generation.load(Ordering::SeqCst) != generation
            || !matches!(self.key_state(), KeyReadState::Pending)
        {
            return Ok(());
        }
        let key_store = Arc::clone(&self.key_store);
        let loaded = tokio::task::spawn_blocking(move || key_store.load_private_key()).await;
        if self.key_generation.load(Ordering::SeqCst) != generation
            || self.shutdown_started.load(Ordering::SeqCst)
        {
            return Ok(());
        }
        match loaded {
            Ok(Ok(Some(key_bytes))) => {
                if read_credentials_file(&self.paths.credentials_path)
                    .ok()
                    .flatten()
                    .is_none()
                {
                    self.paired.store(false, Ordering::SeqCst);
                    self.set_key_state(KeyReadState::Ready);
                    return Ok(());
                }
                let identity = NodeIdentity::from_private_bytes(&key_bytes);
                match self.start_node_with_identity(identity, generation).await {
                    Ok(true) => {}
                    Ok(false) => return Ok(()),
                    Err(err) => {
                        if self.generation_is_current(generation) {
                            self.set_key_state(KeyReadState::Unavailable(err));
                        }
                        return Ok(());
                    }
                }
                if !self.generation_is_current(generation) {
                    // A newer unpair/pair/start owns the node slot now.
                    return Ok(());
                }
                self.paired.store(true, Ordering::SeqCst);
                self.set_key_state(KeyReadState::Ready);
                self.screen_host
                    .set_paused(self.paused.load(Ordering::SeqCst));
                self.screen_host.start();
            }
            Ok(Ok(None)) => {
                if self.key_generation.load(Ordering::SeqCst) == generation
                    && !self.shutdown_started.load(Ordering::SeqCst)
                {
                    self.set_key_state(KeyReadState::Unavailable(
                        "The saved pairing key was not found.".to_string(),
                    ));
                }
            }
            Ok(Err(err)) => {
                if self.key_generation.load(Ordering::SeqCst) == generation
                    && !self.shutdown_started.load(Ordering::SeqCst)
                {
                    self.set_key_state(KeyReadState::Unavailable(format!(
                        "Could not read the saved pairing key: {err}"
                    )));
                }
            }
            Err(err) => {
                if self.key_generation.load(Ordering::SeqCst) == generation
                    && !self.shutdown_started.load(Ordering::SeqCst)
                {
                    self.set_key_state(KeyReadState::Unavailable(format!(
                        "Could not read the saved pairing key: key read task failed: {err}"
                    )));
                }
            }
        }
        Ok(())
    }

    /// Start an explicit retry after a denied or failed key read. Only this
    /// method and the next launch read the key store again.
    pub fn request_key_retry(&self) -> u64 {
        let generation = self.next_key_generation();
        match read_credentials_file(&self.paths.credentials_path) {
            Ok(Some(_)) => {
                self.paired.store(true, Ordering::SeqCst);
                self.set_key_state(KeyReadState::Pending);
            }
            _ => {
                self.paired.store(false, Ordering::SeqCst);
                self.set_key_state(KeyReadState::Ready);
            }
        }
        generation
    }

    pub async fn retry_key(&self) -> AppSnapshot {
        let generation = self.request_key_retry();
        let _ = self.finish_key_attempt(generation).await;
        self.snapshot().await
    }

    fn generation_is_current(&self, generation: u64) -> bool {
        self.key_generation.load(Ordering::SeqCst) == generation
            && !self.shutdown_started.load(Ordering::SeqCst)
    }

    /// Stop the previous node, start one for `identity`, and install it only if
    /// `generation` is still current under the same lock that installs the
    /// handle. A stale attempt stops only the handle it built itself.
    async fn start_node_with_identity(
        &self,
        identity: NodeIdentity,
        generation: u64,
    ) -> Result<bool, String> {
        let old = {
            let mut guard = self
                .node
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if !self.generation_is_current(generation) {
                return Ok(false);
            }
            guard.take()
        };
        if let Some(old) = old {
            old.stop().await;
        }
        if !self.generation_is_current(generation) {
            return Ok(false);
        }
        let policy: Arc<dyn LocalPolicy> = self.engine.clone();
        let mut config = ServiceConfig::new(
            self.paths.credentials_path.clone(),
            Arc::clone(&self.key_store),
            policy,
            Arc::clone(&self.app_executor),
            Arc::clone(&self.audit),
        );
        config.proxy_mode = self.proxy_mode.clone();
        config.platform = self.platform;
        config.paused = self.paused.load(Ordering::SeqCst);
        config.notices = Arc::clone(&self.notices);
        config.update = Some(Arc::clone(&self.update_link));
        let handle = DesktopNodeHandle::start_with_identity(config, identity)
            .await
            .map_err(|err| format!("could not start the node: {err}"))?;
        if !handle.is_running() {
            return Err("Could not load this computer's pairing key. Pair again.".to_string());
        }
        let mut guard = self
            .node
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !self.generation_is_current(generation) {
            drop(guard);
            handle.stop().await;
            return Ok(false);
        }
        *guard = Some(handle);
        Ok(true)
    }

    async fn shutdown_node(&self) {
        let handle = {
            let mut guard = self
                .node
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.take()
        };
        if let Some(handle) = handle {
            handle.stop().await;
        }
    }

    /// Pair from the Hub address and one-time code shown in the web app, save
    /// the key and credentials locally, then connect at once.
    pub async fn pair(&self, hub_address: &str, code: &str) -> Result<(), String> {
        if self.is_paired_now() {
            return Err(
                "This computer is already paired. Unpair it first to pair again.".to_string(),
            );
        }
        let (base_url, code) = parse_pairing_input(hub_address, code)?;
        if self.test_build && !is_local_hub(&base_url) {
            return Err(TEST_BUILD_PAIRING_REFUSED.to_string());
        }
        let hostname = self.hostname.clone().unwrap_or_else(system_hostname);
        let manager = PairingManager::new(
            &base_url,
            Arc::clone(&self.key_store),
            &self.paths.credentials_path,
            Arc::clone(&self.clock),
        );
        let (credentials, identity) = manager
            .request_pair_with_code(&code, self.platform, &hostname)
            .await
            .map_err(|err| friendly_pairing_error(err, &base_url))?;
        let key_bytes = identity.private_bytes();
        let key_guard = self.key_ops.lock().await;
        let key_store = Arc::clone(&self.key_store);
        let store_result =
            tokio::task::spawn_blocking(move || key_store.store_private_key(&key_bytes))
                .await
                .map_err(|err| format!("Could not save this computer's pairing key: {err}"))?;
        if let Err(err) = store_result {
            drop(key_guard);
            return Err(format!("Could not save this computer's pairing key: {err}"));
        }
        if let Err(err) = manager.save_credentials(&credentials) {
            let key_store = Arc::clone(&self.key_store);
            let _ = tokio::task::spawn_blocking(move || key_store.delete_private_key()).await;
            drop(key_guard);
            return Err(friendly_pairing_error(err, &base_url));
        }
        drop(key_guard);
        let generation = self.next_key_generation();
        self.paired.store(true, Ordering::SeqCst);
        self.set_key_state(KeyReadState::Ready);
        match self.start_node_with_identity(identity, generation).await {
            Ok(true) => {}
            Ok(false) => {
                return Err("Pairing was interrupted by another action. Try again.".to_string());
            }
            Err(err) => {
                if self.generation_is_current(generation) {
                    let _ = fs::remove_file(&self.paths.credentials_path);
                    self.paired.store(false, Ordering::SeqCst);
                    self.set_key_state(KeyReadState::Ready);
                    let key_guard = self.key_ops.lock().await;
                    let key_store = Arc::clone(&self.key_store);
                    let _ =
                        tokio::task::spawn_blocking(move || key_store.delete_private_key()).await;
                    drop(key_guard);
                }
                return Err(err);
            }
        }
        self.screen_host
            .set_paused(self.paused.load(Ordering::SeqCst));
        self.screen_host.start();
        Ok(())
    }

    /// Unpair: stop the node and embedded driver, then delete the local key and
    /// credentials. The caller confirms first that the Hub entry should also be
    /// removed in the web app.
    pub async fn unpair(&self) -> Result<(), String> {
        self.next_key_generation();
        let key_guard = self.key_ops.lock().await;
        self.shutdown_node().await;
        self.screen_host.shutdown().await;
        let credentials_result = match fs::remove_file(&self.paths.credentials_path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
        };
        if let Err(err) = credentials_result {
            drop(key_guard);
            return Err(format!("could not remove local pairing: {err}"));
        }
        // Local credentials are gone before the keychain call, so a blocked or
        // denied keychain dialog still leaves the computer unpaired.
        self.paired.store(false, Ordering::SeqCst);
        self.set_key_state(KeyReadState::Ready);
        let key_store = Arc::clone(&self.key_store);
        let key_result = tokio::task::spawn_blocking(move || key_store.delete_private_key()).await;
        drop(key_guard);
        match key_result {
            Ok(Ok(())) => Ok(()),
            Ok(Err(err)) => Err(format!("could not remove local pairing: {err}")),
            Err(err) => Err(format!(
                "could not remove local pairing: key delete task failed: {err}"
            )),
        }
    }

    /// Stop: kill everything running on this computer at once (commands,
    /// Codex, Claude and the screen driver) and pause until Resume. The pause
    /// state is saved afterwards so a save failure never leaves work running.
    pub async fn stop(&self) -> Result<(), String> {
        self.paused.store(true, Ordering::SeqCst);
        self.set_node_paused(true);
        self.screen_host.stop_now();
        write_paused_file(&self.paths.paused_path, true).map_err(|err| {
            format!(
                "Stopped everything on this computer, but could not save the pause state: {err}. It may not stay paused after an app restart."
            )
        })
    }

    /// Resume is the only way to clear the pause; it is available only from
    /// this computer and survives an app restart until pressed. If the saved
    /// pause cannot be cleared, nothing is resumed.
    pub async fn resume(&self) -> Result<(), String> {
        write_paused_file(&self.paths.paused_path, false).map_err(|err| {
            format!("Could not clear the paused state: {err}. tinybots stays paused.")
        })?;
        self.paused.store(false, Ordering::SeqCst);
        self.set_node_paused(false);
        self.screen_host.set_paused(false);
        Ok(())
    }

    fn set_node_paused(&self, paused: bool) {
        let guard = self
            .node
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(node) = guard.as_ref() {
            node.set_paused(paused);
        }
    }

    pub fn save_settings(&self, settings: &Settings, overwrite_broken: bool) -> Result<(), String> {
        let view = self.settings_view();
        if view.broken && !overwrite_broken {
            let reason = view.error.clone().unwrap_or_default();
            return Err(format!(
                "{BROKEN_SETTINGS_PREFIX} settings.toml is broken and was not changed: {reason}"
            ));
        }
        write_settings_atomic(&self.paths.settings_path, settings).map_err(|err| match err {
            SettingsWriteError::Invalid(reason) => format!("Settings were not saved: {reason}"),
            other => format!("Settings were not saved: {other}"),
        })?;
        self.engine.reload_settings();
        Ok(())
    }

    pub fn reload_settings(&self) {
        self.engine.reload_settings();
    }

    /// The tools currently open locally (tests and diagnostics).
    pub fn tools_snapshot(&self) -> crate::policy::ToolSnapshot {
        self.engine.snapshot()
    }

    pub fn refresh_permissions(&self) -> PermissionsView {
        self.screen_host.refresh_permissions().into()
    }

    pub fn request_accessibility(&self) -> Result<PermissionsView, String> {
        self.screen_host.request_accessibility().map(Into::into)
    }

    pub fn request_screen_recording(&self) -> Result<PermissionsView, String> {
        self.screen_host.request_screen_recording().map(Into::into)
    }

    pub fn open_full_disk_access_settings(&self) -> Result<(), String> {
        self.screen_host.open_full_disk_access_settings()
    }

    pub fn dismiss_full_disk_access_step(&self) {
        self.fda_step_dismissed.store(true, Ordering::SeqCst);
    }

    /// Stops local work cleanly, then asks the platform layer to reopen the app
    /// so macOS can apply a permission change that needs a fresh process.
    pub async fn reopen_app(&self) -> Result<(), String> {
        self.shutdown().await;
        self.restart_app()
    }

    /// Starts the replacement app after the caller has stopped local work and
    /// released the single-instance guard.
    pub fn restart_app(&self) -> Result<(), String> {
        self.screen_host.reopen_app()
    }

    pub fn set_autostart(&self, enabled: bool) -> Result<(), String> {
        self.autostart.set_enabled(enabled)
    }

    pub async fn pick_folder(&self) -> Result<Option<String>, String> {
        let picker = Arc::clone(&self.folder_picker);
        tokio::task::spawn_blocking(move || picker.pick_folder())
            .await
            .map_err(|err| format!("Folder picker failed: {err}"))?
    }

    /// Who is using this computer now or a moment ago, for the window's
    /// character. Cheap enough to poll faster than the full snapshot.
    pub fn bot_presence(&self) -> Vec<BotPresence> {
        if self.paused.load(Ordering::SeqCst) {
            return Vec::new();
        }
        self.current_metrics()
            .filter(|metrics| metrics.connected.load(Ordering::SeqCst))
            .map(|metrics| metrics.bot_presence())
            .unwrap_or_default()
    }

    pub fn recent_activity(&self) -> Result<Vec<ActivityItem>, String> {
        self.recent_activity_with_day_starts(&[])
    }

    pub fn recent_activity_with_day_starts(
        &self,
        day_starts: &[u64],
    ) -> Result<Vec<ActivityItem>, String> {
        let records = self
            .audit
            .read_all()
            .map_err(|err| format!("Could not read recent activity: {err}"))?;
        Ok(
            crate::audit::merge_activity(records, ACTIVITY_LIMIT, day_starts)
                .into_iter()
                .map(activity_item)
                .collect(),
        )
    }

    pub fn about(&self) -> AboutInfo {
        AboutInfo {
            version: NODE_VERSION.to_string(),
            notices: THIRD_PARTY_NOTICES.to_string(),
        }
    }

    pub fn tray_model(&self) -> TrayModel {
        let paired = self.is_paired_now();
        let paused = self.paused.load(Ordering::SeqCst);
        let metrics = self.current_metrics();
        let connected = metrics
            .as_ref()
            .is_some_and(|metrics| metrics.connected.load(Ordering::SeqCst));
        let working_bots = if connected {
            metrics
                .as_ref()
                .map(|metrics| metrics.active_bots())
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let hub_url = if paired { self.saved_hub_url() } else { None };
        build_tray_model(paired, paused, connected, &working_bots, hub_url.as_deref())
    }

    /// The Hub address saved by pairing, but only when it is a plain http(s)
    /// URL. This is the only address the tray will open.
    fn saved_hub_url(&self) -> Option<String> {
        let credentials = read_credentials_file(&self.paths.credentials_path).ok()??;
        safe_hub_url(&credentials.hub_url)
    }

    /// The tray "Open tinybots" action: open the paired Hub address in the
    /// default browser. It refuses anything but the validated saved address and
    /// never goes through a shell.
    pub fn open_hub_url(&self) -> Result<(), String> {
        if !self.is_paired_now() {
            return Err(
                "This computer is not paired, so there is no tinybots address to open. Pair it first."
                    .to_string(),
            );
        }
        let Some(url) = self.saved_hub_url() else {
            return Err(
                "The saved tinybots address is not a valid http(s) address. Pair this computer again in the tinybots web app."
                    .to_string(),
            );
        };
        self.url_opener.open(&url)
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn is_node_running(&self) -> bool {
        self.node
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .is_some_and(|node| node.is_running())
    }

    pub fn is_paired_now(&self) -> bool {
        if !self.paired.load(Ordering::SeqCst) {
            return false;
        }
        if !self.paths.credentials_path.is_file() {
            self.paired.store(false, Ordering::SeqCst);
            return false;
        }
        if self
            .current_metrics()
            .is_some_and(|metrics| metrics.revoked.load(Ordering::SeqCst))
        {
            self.paired.store(false, Ordering::SeqCst);
            return false;
        }
        true
    }

    fn current_metrics(&self) -> Option<Arc<NodeMetrics>> {
        let guard = self
            .node
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.as_ref().and_then(|node| node.metrics())
    }

    fn settings_view(&self) -> SettingsView {
        let state = load_settings(&self.paths.settings_path);
        if state.valid {
            SettingsView {
                settings: state.settings,
                broken: false,
                error: None,
            }
        } else {
            SettingsView {
                settings: Settings::all_off(),
                broken: true,
                error: state.reason,
            }
        }
    }

    fn screen_view(&self) -> ScreenView {
        let status = self.screen_host.status();
        let (state, reason) = match &status.state {
            ScreenState::Off => ("off", None),
            ScreenState::Starting => ("starting", None),
            ScreenState::Ready => ("ready", None),
            ScreenState::NeedsPermission => (
                "needs_permission",
                Some(if self.platform == Platform::Macos {
                    "macOS permissions are missing".to_string()
                } else {
                    crate::screen::screen_unavailable_reason().unwrap_or_else(|| {
                        "screen control is not available on this computer".to_string()
                    })
                }),
            ),
            ScreenState::Unavailable { reason } => ("unavailable", Some(reason.clone())),
            ScreenState::Failed { reason } => ("failed", Some(reason.clone())),
        };
        let driver_problem = match &status.state {
            ScreenState::Failed { reason } => Some(reason.clone()),
            _ => self.screen_host.driver_error(),
        };
        ScreenView {
            state: state.to_string(),
            reason,
            driver_problem,
        }
    }

    pub async fn snapshot(&self) -> AppSnapshot {
        let credentials = read_credentials_file(&self.paths.credentials_path)
            .ok()
            .flatten();
        let paired = self.is_paired_now() && credentials.is_some();
        let (key_status, key_error) = match self.key_state() {
            KeyReadState::Ready => ("ready".to_string(), None),
            KeyReadState::Pending => ("pending".to_string(), None),
            KeyReadState::Unavailable(message) => ("unavailable".to_string(), Some(message)),
        };
        let metrics = self.current_metrics();
        let connected = metrics
            .as_ref()
            .is_some_and(|metrics| metrics.connected.load(Ordering::SeqCst));
        let working_bots = if connected {
            metrics
                .as_ref()
                .map(|metrics| metrics.active_bots())
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let paused = self.paused.load(Ordering::SeqCst);
        let hub_url = if paired { self.saved_hub_url() } else { None };
        let tray = build_tray_model(paired, paused, connected, &working_bots, hub_url.as_deref());
        let settings = self.settings_view();
        let permissions: PermissionsView = self.screen_host.platform_permissions().into();
        let show_full_disk_access_step = self.platform == Platform::Macos
            && !paired
            && !permissions.full_disk_access
            && !self.fda_step_dismissed.load(Ordering::SeqCst);
        let codex_found = self.native.program_found("codex").await;
        let claude_found = self.native.program_found("claude").await;
        let antigravity_found = self.native.program_found("agy").await;
        let opencode_found = self.native.program_found("opencode").await;
        let pi_found = self.native.program_found("pi").await;
        let autostart_enabled = self.autostart.is_enabled().unwrap_or(false);
        let conversion_notice = self
            .conversion_notice
            .lock()
            .ok()
            .and_then(|mut guard| guard.take());
        AppSnapshot {
            version: NODE_VERSION.to_string(),
            platform: platform_key(self.platform).to_string(),
            is_macos: self.platform == Platform::Macos,
            paired,
            key_status,
            key_error,
            connected,
            paused,
            working_bots,
            tray_state: tray.state.key().to_string(),
            tray_text: tray.status_text,
            tray_detail: tray.detail_text,
            hub_address: credentials.as_ref().map(|creds| creds.hub_url.clone()),
            machine_id: credentials.as_ref().map(|creds| creds.machine_id.clone()),
            hostname: credentials
                .as_ref()
                .map(|creds| creds.hostname.clone())
                .or_else(|| self.hostname.clone()),
            settings: settings.settings,
            settings_broken: settings.broken,
            settings_error: settings.error,
            conversion_notice,
            screen: self.screen_view(),
            permissions,
            show_full_disk_access_step,
            codex_found,
            claude_found,
            antigravity_found,
            opencode_found,
            pi_found,
            autostart_enabled,
            test_build: self.test_build,
            notice: None,
        }
    }

    /// If the Hub revoked this computer, stop the node and embedded driver and
    /// show it as not paired. Called by the tray poller. Shutdown deliberately
    /// depends on a node or driver still existing, because the window's
    /// `get_state` may have already cleared the paired flag.
    pub async fn reconcile_revocation(&self) {
        let revoked = self
            .current_metrics()
            .is_some_and(|metrics| metrics.revoked.load(Ordering::SeqCst));
        if !revoked {
            return;
        }
        self.paired.store(false, Ordering::SeqCst);
        let has_node = {
            let guard = self
                .node
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.is_some()
        };
        let has_driver = self.screen_host.is_started();
        if has_node {
            self.shutdown_node().await;
        }
        if has_driver {
            self.screen_host.shutdown().await;
        }
    }

    /// Quit: stop the node and embedded driver, including every child process.
    /// Does not change the persisted pause state.
    pub async fn shutdown(&self) {
        if self.shutdown_started.swap(true, Ordering::SeqCst) {
            return;
        }
        self.next_key_generation();
        self.shutdown_node().await;
        self.screen_host.shutdown().await;
        // Give cancelled executor futures their reaper grace so a running
        // command or agent child is killed and dropped before the process exits.
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
}

struct SettingsView {
    settings: Settings,
    broken: bool,
    error: Option<String>,
}

fn activity_item(record: crate::audit::MergedActivity) -> ActivityItem {
    ActivityItem {
        timestamp_ms: record.timestamp,
        bot: record.bot,
        tool: record.tool,
        result: record.result,
        error: record.error,
        count: record.count,
    }
}

fn platform_key(platform: Platform) -> &'static str {
    match platform {
        Platform::Macos => "macos",
        Platform::Windows => "windows",
        Platform::Linux => "linux",
    }
}

pub fn normalize_hub_address(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Enter the Hub address, for example https://tinybots.example.com.".to_string());
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let url = url::Url::parse(&with_scheme).map_err(|_| {
        "Enter a valid Hub address, for example https://tinybots.example.com.".to_string()
    })?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("The Hub address must start with http:// or https://.".to_string());
    }
    let Some(host) = url.host_str() else {
        return Err(
            "Enter a valid Hub address, for example https://tinybots.example.com.".to_string(),
        );
    };
    if url.scheme() == "http" {
        let plain_host = host.trim_matches(['[', ']']);
        let loopback = plain_host.eq_ignore_ascii_case("localhost")
            || plain_host
                .parse::<std::net::IpAddr>()
                .map(|ip| ip.is_loopback())
                .unwrap_or(false);
        if !loopback {
            return Err(
                "The Hub address must use https:// (http:// is allowed only for localhost)."
                    .to_string(),
            );
        }
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("The Hub address must not include a query string or fragment.".to_string());
    }
    Ok(with_scheme.trim_end_matches('/').to_string())
}

/// Parse the single-string pairing link copied from the web app:
/// `https://hub.example.com/#pair=XXXX-XXXX-XXXX`. Returns `Ok(None)` when the
/// input is not a pairing link so callers can fall back to the Hub address and
/// code fields.
pub fn parse_pairing_link(input: &str) -> Result<Option<(String, String)>, String> {
    let trimmed = input.trim();
    if !trimmed.contains("://") {
        return Ok(None);
    }
    let url = url::Url::parse(trimmed)
        .map_err(|_| "Enter a valid pairing link or Hub address.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Ok(None);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("The pairing link must not include sign-in details.".to_string());
    }
    let has_query_code = url
        .query_pairs()
        .any(|(key, _)| key == "pair" || key == "code");
    let has_fragment_code = url
        .fragment()
        .map(|fragment| {
            url::form_urlencoded::parse(fragment.as_bytes())
                .any(|(key, _)| key == "pair" || key == "code")
        })
        .unwrap_or(false);
    if !has_query_code && !has_fragment_code {
        return Ok(None);
    }
    if url.path() != "/" && !url.path().is_empty() {
        return Err("The pairing link must point to the Hub address.".to_string());
    }
    let raw_code = if let Some(fragment) = url.fragment() {
        url::form_urlencoded::parse(fragment.as_bytes())
            .chain(url.query_pairs())
            .find(|(key, _)| key == "pair" || key == "code")
            .map(|(_, value)| value.into_owned())
    } else {
        url.query_pairs()
            .find(|(key, _)| key == "pair" || key == "code")
            .map(|(_, value)| value.into_owned())
    };
    let Some(raw_code) = raw_code else {
        return Ok(None);
    };
    let code = normalize_pairing_code(&raw_code);
    if !is_valid_pairing_code(&code) {
        return Err(
            "The pairing link does not contain a valid 12-character pairing code.".to_string(),
        );
    }
    let origin = url.origin().ascii_serialization();
    let hub = normalize_hub_address(&origin)?;
    Ok(Some((hub, code)))
}

fn parse_pairing_input(hub_address: &str, code: &str) -> Result<(String, String), String> {
    if let Some((hub, link_code)) = parse_pairing_link(hub_address)? {
        let supplied = normalize_pairing_code(code);
        if !supplied.is_empty() && supplied != link_code {
            return Err("The pairing link already includes a pairing code.".to_string());
        }
        return Ok((hub, link_code));
    }
    let base_url = normalize_hub_address(hub_address)?;
    let normalized = normalize_pairing_code(code);
    if normalized.is_empty() {
        return Err(
            "Paste the pairing link from the tinybots web app, or enter its 12-character code."
                .to_string(),
        );
    }
    if !is_valid_pairing_code(&normalized) {
        return Err("Enter the 12-character pairing code from the tinybots web app.".to_string());
    }
    Ok((base_url, normalized))
}

fn is_local_hub(base_url: &str) -> bool {
    url::Url::parse(base_url)
        .ok()
        .and_then(|url| url.host_str().map(is_loopback_host))
        .unwrap_or(false)
}

fn friendly_pairing_error(err: PairingError, hub_address: &str) -> String {
    match err {
        PairingError::InvalidCode => {
            "Enter the 12-character pairing code from the tinybots web app.".to_string()
        }
        PairingError::Expired => {
            "That pairing code has expired. Create a new code in the tinybots web app and try again."
                .to_string()
        }
        PairingError::Http(_) => format!(
            "Could not reach the Hub at {hub_address}. Check the address and your connection, then try again."
        ),
        PairingError::Redirect { .. } => {
            "The Hub address redirected to another address. Enter the final Hub address shown after the redirect and try again."
                .to_string()
        }
        PairingError::Hub { status, message } => {
            if status == 410 {
                "That pairing code has expired. Create a new code in the tinybots web app and try again."
                    .to_string()
            } else if status == 401 || status == 409 {
                "That pairing code is wrong or has already been used. Create a new code in the tinybots web app and try again."
                    .to_string()
            } else if status == 429 {
                "Too many pairing attempts. Wait a minute and try again.".to_string()
            } else if status == 404 {
                format!(
                    "The Hub at {hub_address} did not accept pairing. Check the Hub address and try again."
                )
            } else {
                format!("The Hub rejected pairing: {message}")
            }
        }
        PairingError::InvalidResponse(_) => {
            "The Hub returned an unexpected response. Check the Hub address and try again."
                .to_string()
        }
        PairingError::KeyStore(err) => {
            format!("Could not save this computer's pairing key: {err}")
        }
        PairingError::Io(err) => {
            format!("Could not save this computer's pairing: {err}")
        }
        PairingError::Json(err) => {
            format!("Could not save this computer's pairing: {err}")
        }
    }
}

pub fn read_paused_file(path: &Path) -> bool {
    match fs::read_to_string(path) {
        Ok(text) => matches!(text.trim(), "1" | "true" | "yes"),
        Err(_) => false,
    }
}

pub fn write_paused_file(path: &Path, paused: bool) -> io::Result<()> {
    if paused {
        if let Some(parent) = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            fs::create_dir_all(parent)?;
        }
        let file_name = path.file_name().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "pause path has no file name")
        })?;
        let temp_path = path.with_file_name(format!(
            "{}.tmp-{}",
            file_name.to_string_lossy(),
            std::process::id()
        ));
        let result = (|| -> io::Result<()> {
            fs::write(&temp_path, b"1\n")?;
            match fs::rename(&temp_path, path) {
                Ok(()) => Ok(()),
                Err(first_error) => {
                    // Windows rename does not replace an existing file.
                    if path.is_file() {
                        fs::remove_file(path)?;
                        fs::rename(&temp_path, path)
                    } else {
                        Err(first_error)
                    }
                }
            }
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp_path);
        }
        result
    } else {
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
        }
    }
}

fn system_hostname() -> String {
    let from_env = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|value| !value.trim().is_empty());
    if let Some(name) = from_env {
        return name;
    }
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        // SAFETY: `buf` is a valid writable buffer of the given length.
        let rc = unsafe { libc::gethostname(buf.as_mut_ptr() as *mut libc::c_char, buf.len()) };
        if rc == 0 {
            let end = buf.iter().position(|byte| *byte == 0).unwrap_or(buf.len());
            let name = String::from_utf8_lossy(&buf[..end]).trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
    }
    "computer".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hub_addresses_are_validated_and_normalized() {
        assert_eq!(
            normalize_hub_address(" https://tinybots.example.com/ ").expect("valid"),
            "https://tinybots.example.com"
        );
        assert_eq!(
            normalize_hub_address("tinybots.example.com").expect("scheme added"),
            "https://tinybots.example.com"
        );
        assert_eq!(
            normalize_hub_address("http://127.0.0.1:8787").expect("loopback"),
            "http://127.0.0.1:8787"
        );
        assert_eq!(
            normalize_hub_address("http://[::1]:8787").expect("IPv6 loopback"),
            "http://[::1]:8787"
        );
        assert_eq!(
            normalize_hub_address("http://localhost:8787").expect("localhost"),
            "http://localhost:8787"
        );
        assert!(normalize_hub_address("http://tinybots.example.com").is_err());
        assert!(normalize_hub_address("http://192.168.1.20:8787").is_err());
        assert!(normalize_hub_address("").is_err());
        assert!(normalize_hub_address("ftp://example.com").is_err());
        assert!(normalize_hub_address("https://example.com/path?x=1").is_err());
    }

    #[test]
    fn redirect_pairing_errors_tell_the_owner_to_enter_the_final_address() {
        let message = friendly_pairing_error(
            PairingError::Redirect { status: 307 },
            "https://hub.example.com",
        );
        assert!(message.contains("redirected"), "message was {message}");
        assert!(
            message.contains("final Hub address"),
            "message was {message}"
        );
    }

    #[test]
    fn pairing_codes_are_trimmed_grouped_and_normalized() {
        assert_eq!(normalize_pairing_code(" k7m9 q2x4-8rtv "), "K7M9Q2X48RTV");
        assert_eq!(normalize_pairing_code("o1il-2345-6789"), "011123456789");
        assert_eq!(normalize_pairing_code("   "), "");
        assert!(is_valid_pairing_code("K7M9-Q2X4-8RTV"));
        assert!(!is_valid_pairing_code("123456"));
        assert!(!is_valid_pairing_code("K7M9Q2X48RTU"));
    }

    #[test]
    fn pairing_links_carry_the_hub_and_code_and_reject_malformed_input() {
        let (hub, code) = parse_pairing_link(" https://hub.example.com/#pair=K7M9-Q2X4-8RTV ")
            .expect("parse")
            .expect("link");
        assert_eq!(hub, "https://hub.example.com");
        assert_eq!(code, "K7M9Q2X48RTV");

        let (query_hub, query_code) =
            parse_pairing_link("https://hub.example.com/?code=K7M9-Q2X4-8RTV")
                .expect("parse")
                .expect("link");
        assert_eq!(query_hub, "https://hub.example.com");
        assert_eq!(query_code, "K7M9Q2X48RTV");

        assert_eq!(
            parse_pairing_link("https://hub.example.com").expect("not a link"),
            None
        );
        assert!(parse_pairing_link("https://hub.example.com/#pair=short").is_err());
        assert!(
            parse_pairing_link("https://user:pass@hub.example.com/#pair=K7M9-Q2X4-8RTV").is_err()
        );
        assert!(parse_pairing_link("https://hub.example.com/path#pair=K7M9-Q2X4-8RTV").is_err());
        assert!(parse_pairing_input("https://hub.example.com", "123456").is_err());
        assert_eq!(
            parse_pairing_input("https://hub.example.com", " k7m9-q2x4-8rtv ")
                .expect("legacy fields"),
            (
                "https://hub.example.com".to_string(),
                "K7M9Q2X48RTV".to_string()
            )
        );
    }

    const SHARED_PAIRING_LINK_VECTORS_JSON: &str =
        include_str!("../../../packages/protocol/test-vectors/pairing-codes.json");

    #[test]
    fn shared_pairing_link_vectors_match_typescript() {
        let vectors: serde_json::Value =
            serde_json::from_str(SHARED_PAIRING_LINK_VECTORS_JSON).expect("parse shared vectors");
        for vector in vectors["links"].as_array().expect("links array") {
            let hub = vector["hubAddress"].as_str().expect("hubAddress");
            let normalized = vector["normalized"].as_str().expect("normalized");
            for field in ["link", "queryLink"] {
                let input = vector[field].as_str().expect(field);
                let (parsed_hub, parsed_code) = parse_pairing_link(input)
                    .expect("parse requested link")
                    .expect("recognized link");
                assert_eq!(parsed_hub, hub);
                assert_eq!(parsed_code, normalized);
            }
        }
    }

    #[test]
    fn instance_path_lives_in_the_config_folder() {
        let paths = AppPaths::in_dir("/tmp/tinybots-config-test");
        assert_eq!(
            paths.instance_path(),
            PathBuf::from("/tmp/tinybots-config-test/instance.port")
        );
    }

    #[test]
    fn about_notices_are_the_platform_notices_with_license_texts() {
        let target = if cfg!(target_os = "windows") {
            "x86_64-pc-windows-msvc"
        } else if cfg!(target_os = "linux") {
            "x86_64-unknown-linux-gnu"
        } else {
            "aarch64-apple-darwin"
        };
        assert!(THIRD_PARTY_NOTICES.contains(&format!("Target: `{target}`")));
        assert!(THIRD_PARTY_NOTICES.contains("## License texts"));
        assert!(THIRD_PARTY_NOTICES.contains("cua-driver"));
        assert!(THIRD_PARTY_NOTICES.contains("Plus Jakarta Sans"));
        assert!(!THIRD_PARTY_NOTICES.contains("## Packages without a bundled license text"));
    }

    #[test]
    fn pause_file_round_trips_and_defaults_off() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("paused");
        assert!(!read_paused_file(&path));
        write_paused_file(&path, true).expect("pause");
        assert!(read_paused_file(&path));
        write_paused_file(&path, false).expect("resume");
        assert!(!read_paused_file(&path));
        assert!(!path.exists());
    }
}
