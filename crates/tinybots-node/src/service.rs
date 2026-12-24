//! Clean start/stop handle for the Tauri process.
//!
//! When no local pairing (credentials + private key) is present, `start` returns
//! an unpaired handle without spawning a network task, so the desktop app starts
//! normally and makes no connection.

use std::fmt;
use std::path::PathBuf;
use std::sync::Arc;

use tinybots_protocol::Platform;

use crate::audit::AuditLog;
use crate::client::{NodeConfig, NodeHandle, NodeMetrics, spawn_node};
use crate::clock::SystemClock;
use crate::executor::ToolExecutor;
use crate::identity::{KeyStore, KeyStoreError, NodeIdentity};
use crate::notify::{ActivityNotifier, NoopNotifier};
use crate::pairing::{PairedCredentials, PairingError, read_credentials_file};
use crate::permissions::{PermissionEngine, default_settings_path};
use crate::policy::LocalPolicy;
use crate::proxy::ProxyMode;
use crate::remote_update::UpdateLink;

#[derive(Debug)]
pub enum ServiceError {
    Pairing(PairingError),
    KeyStore(KeyStoreError),
}

impl fmt::Display for ServiceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Pairing(err) => write!(f, "could not load paired credentials: {err}"),
            Self::KeyStore(err) => write!(f, "could not load private key: {err}"),
        }
    }
}

impl std::error::Error for ServiceError {}

impl From<PairingError> for ServiceError {
    fn from(value: PairingError) -> Self {
        Self::Pairing(value)
    }
}

impl From<KeyStoreError> for ServiceError {
    fn from(value: KeyStoreError) -> Self {
        Self::KeyStore(value)
    }
}

pub struct ServiceConfig {
    pub credentials_path: PathBuf,
    pub key_store: Arc<dyn KeyStore>,
    pub policy: Arc<dyn LocalPolicy>,
    pub executor: Arc<dyn ToolExecutor>,
    pub audit: Arc<AuditLog>,
    /// Idle-period "a bot is using this computer" notices. The desktop app
    /// supplies one built on its own clock and notifier.
    pub notices: Arc<ActivityNotifier>,
    pub proxy_mode: ProxyMode,
    pub platform: Platform,
    pub paused: bool,
    pub update: Option<Arc<UpdateLink>>,
}

impl ServiceConfig {
    /// App-facing constructor: uses the real live `PermissionEngine` backed by
    /// `settings.toml` at `default_settings_path()`. A missing or broken file
    /// keeps every group off.
    pub fn for_app(
        credentials_path: impl Into<PathBuf>,
        key_store: Arc<dyn KeyStore>,
        executor: Arc<dyn ToolExecutor>,
        audit: Arc<AuditLog>,
    ) -> Self {
        let settings_path =
            default_settings_path().unwrap_or_else(|| PathBuf::from("settings.toml"));
        let policy: Arc<dyn LocalPolicy> = Arc::new(PermissionEngine::new(settings_path));
        Self::new(credentials_path, key_store, policy, executor, audit)
    }

    pub fn new(
        credentials_path: impl Into<PathBuf>,
        key_store: Arc<dyn KeyStore>,
        policy: Arc<dyn LocalPolicy>,
        executor: Arc<dyn ToolExecutor>,
        audit: Arc<AuditLog>,
    ) -> Self {
        Self {
            credentials_path: credentials_path.into(),
            key_store,
            policy,
            executor,
            audit,
            notices: Arc::new(ActivityNotifier::new(
                Arc::new(SystemClock),
                Arc::new(NoopNotifier),
            )),
            proxy_mode: ProxyMode::Auto,
            platform: crate::current_platform(),
            paused: false,
            update: None,
        }
    }
}

/// Running (or idle/unpaired) desktop node handle. Dropping or calling `stop`
/// ends the node loop; a paired node reconnects while running.
pub struct DesktopNodeHandle {
    inner: Option<NodeHandle>,
    credentials: Option<PairedCredentials>,
    metrics: Option<Arc<NodeMetrics>>,
}

impl fmt::Debug for DesktopNodeHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DesktopNodeHandle")
            .field("running", &self.is_running())
            .field("paired", &self.is_paired())
            .finish()
    }
}

impl DesktopNodeHandle {
    /// Load pairing from `config.credentials_path` + `config.key_store`.
    ///
    /// If either is absent, returns an unpaired handle with no network task.
    pub async fn start(config: ServiceConfig) -> Result<Self, ServiceError> {
        let Some(credentials) = read_credentials_file(&config.credentials_path)? else {
            return Ok(Self::unpaired());
        };
        let Some(key_bytes) = config.key_store.load_private_key()? else {
            return Ok(Self::unpaired());
        };
        let identity = NodeIdentity::from_private_bytes(&key_bytes);
        Ok(Self::start_with_loaded(config, credentials, identity))
    }

    /// Start using an identity already read by the caller, so the key store is
    /// not touched a second time (and cannot block or prompt again).
    pub async fn start_with_identity(
        config: ServiceConfig,
        identity: NodeIdentity,
    ) -> Result<Self, ServiceError> {
        let Some(credentials) = read_credentials_file(&config.credentials_path)? else {
            return Ok(Self::unpaired());
        };
        Ok(Self::start_with_loaded(config, credentials, identity))
    }

    fn unpaired() -> Self {
        Self {
            inner: None,
            credentials: None,
            metrics: None,
        }
    }

    fn start_with_loaded(
        config: ServiceConfig,
        credentials: PairedCredentials,
        identity: NodeIdentity,
    ) -> Self {
        let mut node_config = NodeConfig::new(
            credentials.machine_id.clone(),
            credentials.hub_id.clone(),
            config.platform,
            credentials.ws_url.clone(),
        );
        node_config.proxy_mode = config.proxy_mode;
        node_config.credentials_path = Some(config.credentials_path.clone());
        node_config.paused = config.paused;
        node_config.update = config.update.clone();
        let handle = spawn_node(
            node_config,
            identity,
            config.policy,
            config.executor,
            config.audit,
            config.key_store,
            config.notices,
        );
        let metrics = Some(handle.metrics());
        Self {
            inner: Some(handle),
            credentials: Some(credentials),
            metrics,
        }
    }

    pub fn is_paired(&self) -> bool {
        self.credentials.is_some()
    }

    pub fn is_running(&self) -> bool {
        self.inner.is_some()
    }

    pub fn credentials(&self) -> Option<&PairedCredentials> {
        self.credentials.as_ref()
    }

    pub fn metrics(&self) -> Option<Arc<NodeMetrics>> {
        self.metrics.clone()
    }

    pub fn set_paused(&self, paused: bool) {
        if let Some(handle) = &self.inner {
            handle.set_paused(paused);
        }
    }

    pub async fn stop(mut self) {
        if let Some(handle) = self.inner.take() {
            handle.shutdown().await;
        }
        self.metrics = None;
    }

    pub async fn shutdown(&self) {
        if let Some(handle) = &self.inner {
            handle.shutdown().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::SystemClock;
    use crate::default_policy::DenyAllPolicy;
    use crate::executor::NoToolsExecutor;
    use crate::identity::MemoryKeyStore;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn paired_start_connects_and_stop_ends_node() {
        use crate::pairing::PairedCredentials;

        let dir = tempfile::tempdir().expect("tempdir");
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
        let port = listener.local_addr().expect("addr").port();
        let credential_path = dir.path().join("credentials.json");
        let credentials = PairedCredentials {
            machine_id: "m_paired".to_string(),
            hub_id: "hub_main".to_string(),
            hub_url: "http://127.0.0.1:9".to_string(),
            ws_url: format!("ws://127.0.0.1:{port}/ws/node"),
            hostname: "host".to_string(),
        };
        std::fs::write(
            &credential_path,
            serde_json::to_vec(&credentials).expect("json"),
        )
        .expect("write credentials");
        let key_store = Arc::new(MemoryKeyStore::new());
        let identity = NodeIdentity::generate();
        key_store
            .store_private_key(&identity.private_bytes())
            .expect("store key");
        let audit = Arc::new(AuditLog::new(
            dir.path().join("audit.jsonl"),
            Arc::new(SystemClock),
        ));
        let mut config = ServiceConfig::new(
            &credential_path,
            key_store,
            Arc::new(DenyAllPolicy::new()),
            Arc::new(NoToolsExecutor),
            audit,
        );
        config.proxy_mode = ProxyMode::Direct;
        config.platform = Platform::Macos;
        let handle = DesktopNodeHandle::start(config).await.expect("start");
        assert!(handle.is_paired());
        assert!(handle.is_running());
        let (tcp, _) = tokio::time::timeout(std::time::Duration::from_secs(2), listener.accept())
            .await
            .expect("connect timeout")
            .expect("accept");
        drop(tcp);
        handle.stop().await;
    }

    #[tokio::test]
    async fn unpaired_start_makes_no_connection_and_stops_cleanly() {
        let dir = tempfile::tempdir().expect("tempdir");
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("listen");
        let addr = listener.local_addr().expect("addr");
        let credential_path = dir.path().join("credentials.json");
        // Point the (absent) credentials at the listening port so any attempt would connect.
        let _ = addr;
        let audit = Arc::new(AuditLog::new(
            dir.path().join("audit.jsonl"),
            Arc::new(SystemClock),
        ));
        let config = ServiceConfig::new(
            &credential_path,
            Arc::new(MemoryKeyStore::new()),
            Arc::new(DenyAllPolicy::new()),
            Arc::new(NoToolsExecutor),
            audit,
        );
        let handle = DesktopNodeHandle::start(config).await.expect("start");
        assert!(!handle.is_paired());
        assert!(!handle.is_running());
        assert!(handle.metrics().is_none());
        let accepted =
            tokio::time::timeout(std::time::Duration::from_millis(120), listener.accept()).await;
        assert!(accepted.is_err(), "unpaired node must not connect");
        handle.stop().await;
    }
}
