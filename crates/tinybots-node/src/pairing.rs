//! Pairing client and request/response types (design v7 §5.1, §6.2).
//!
//! The Hub pairing route is not implemented yet. This module defines the expected
//! contract, documented in the pull request:
//!
//! `POST {hub_url}/api/machines/pair`
//! request  `PairRequest`  (12-character code, Ed25519 pubkey, platform, hostname)
//! response `PairResponse` (machine_id, hub_id, optional name and ws_url)
//!
//! A pairing code is valid for 10 minutes (`PAIRING_CODE_TTL_MS`).

use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tinybots_protocol::Platform;

use crate::clock::Clock;
use crate::fsutil::{set_private_file_permissions, write_private_file};
use crate::identity::{KeyStore, KeyStoreError, NodeIdentity};

pub const PAIRING_CODE_TTL_MS: u64 = 10 * 60 * 1000;
pub const PAIRING_CODE_TTL: Duration = Duration::from_millis(PAIRING_CODE_TTL_MS);
pub const PAIRING_ROUTE: &str = "/api/machines/pair";

/// Crockford base32 pairing codes: 12 characters carry 60 bits, matching the
/// Node and web clients. I, L, O and U are excluded from generated codes.
pub const PAIRING_CODE_ALPHABET: &str = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
pub const PAIRING_CODE_LENGTH: usize = 12;

pub fn normalize_pairing_code(input: &str) -> String {
    input
        .trim()
        .chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '-')
        .map(|ch| match ch.to_ascii_uppercase() {
            'I' | 'L' => '1',
            'O' => '0',
            other => other,
        })
        .collect()
}

pub fn is_valid_pairing_code(input: &str) -> bool {
    let code = normalize_pairing_code(input);
    code.chars().count() == PAIRING_CODE_LENGTH
        && code.chars().all(|ch| PAIRING_CODE_ALPHABET.contains(ch))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairRequest {
    pub code: String,
    pub pubkey: String,
    pub platform: Platform,
    pub hostname: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairResponse {
    pub machine_id: String,
    pub hub_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ws_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairErrorResponse {
    #[serde(default)]
    pub error: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

#[derive(Debug)]
pub enum PairingError {
    Expired,
    InvalidCode,
    Http(reqwest::Error),
    Redirect { status: u16 },
    Hub { status: u16, message: String },
    InvalidResponse(String),
    KeyStore(KeyStoreError),
    Io(std::io::Error),
    Json(serde_json::Error),
}

impl fmt::Display for PairingError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Expired => write!(f, "pairing short code expired (10-minute limit)"),
            Self::InvalidCode => write!(
                f,
                "pairing code must be 12 characters from the pairing-code alphabet"
            ),
            Self::Http(err) => write!(f, "pairing HTTP request failed: {err}"),
            Self::Redirect { status } => {
                write!(f, "pairing endpoint redirected (HTTP {status})")
            }
            Self::Hub { status, message } => {
                write!(f, "pairing rejected by Hub (HTTP {status}): {message}")
            }
            Self::InvalidResponse(msg) => write!(f, "invalid pairing response: {msg}"),
            Self::KeyStore(err) => write!(f, "could not store private key: {err}"),
            Self::Io(err) => write!(f, "credentials I/O error: {err}"),
            Self::Json(err) => write!(f, "credentials JSON error: {err}"),
        }
    }
}

impl std::error::Error for PairingError {}

impl From<reqwest::Error> for PairingError {
    fn from(value: reqwest::Error) -> Self {
        Self::Http(value)
    }
}

impl From<KeyStoreError> for PairingError {
    fn from(value: KeyStoreError) -> Self {
        Self::KeyStore(value)
    }
}

impl From<std::io::Error> for PairingError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value)
    }
}

impl From<serde_json::Error> for PairingError {
    fn from(value: serde_json::Error) -> Self {
        Self::Json(value)
    }
}

/// A pairing short code entered on this machine, valid for 10 minutes from entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairingSession {
    code: String,
    issued_at_ms: u64,
    expires_at_ms: u64,
}

impl PairingSession {
    pub fn new(code: impl Into<String>, clock: &dyn Clock) -> Self {
        let issued_at_ms = clock.now_ms();
        Self {
            code: code.into(),
            issued_at_ms,
            expires_at_ms: issued_at_ms.saturating_add(PAIRING_CODE_TTL_MS),
        }
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    pub fn issued_at_ms(&self) -> u64 {
        self.issued_at_ms
    }

    pub fn expires_at_ms(&self) -> u64 {
        self.expires_at_ms
    }

    pub fn is_expired(&self, clock: &dyn Clock) -> bool {
        clock.now_ms() >= self.expires_at_ms
    }
}

#[derive(Debug, Clone)]
pub struct PairingClient {
    base_url: String,
    http: reqwest::Client,
}

impl PairingClient {
    pub fn new(base_url: impl Into<String>) -> Result<Self, PairingError> {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            base_url: base_url.into().trim_end_matches('/').to_string(),
            http,
        })
    }

    pub fn with_http(base_url: impl Into<String>, http: reqwest::Client) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_string(),
            http,
        }
    }

    pub fn pairing_url(&self) -> String {
        format!("{}{}", self.base_url, PAIRING_ROUTE)
    }

    pub async fn pair(
        &self,
        session: &PairingSession,
        identity: &NodeIdentity,
        platform: Platform,
        hostname: &str,
        clock: &dyn Clock,
    ) -> Result<PairResponse, PairingError> {
        let normalized_code = normalize_pairing_code(session.code());
        if !is_valid_pairing_code(&normalized_code) {
            return Err(PairingError::InvalidCode);
        }
        if session.is_expired(clock) {
            return Err(PairingError::Expired);
        }
        let request = PairRequest {
            code: normalized_code,
            pubkey: identity.pubkey_b64url(),
            platform,
            hostname: hostname.to_string(),
        };
        let response = self
            .http
            .post(self.pairing_url())
            .json(&request)
            .send()
            .await?;
        let status = response.status();
        if status.is_redirection() {
            return Err(PairingError::Redirect {
                status: status.as_u16(),
            });
        }
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            let message = serde_json::from_str::<PairErrorResponse>(&body)
                .map(|e| {
                    if e.error.is_empty() {
                        body.clone()
                    } else {
                        e.error
                    }
                })
                .unwrap_or(body);
            return Err(PairingError::Hub {
                status: status.as_u16(),
                message,
            });
        }
        let parsed: PairResponse = response.json().await?;
        if parsed.machine_id.trim().is_empty() || parsed.hub_id.trim().is_empty() {
            return Err(PairingError::InvalidResponse(
                "machine_id and hub_id must be non-empty".to_string(),
            ));
        }
        Ok(parsed)
    }
}

/// Credentials saved locally after pairing (the private key lives only in the `KeyStore`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairedCredentials {
    pub machine_id: String,
    pub hub_id: String,
    pub hub_url: String,
    pub ws_url: String,
    pub hostname: String,
}

pub fn read_credentials_file(path: &Path) -> Result<Option<PairedCredentials>, PairingError> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

pub struct PairingManager {
    base_url: String,
    key_store: Arc<dyn KeyStore>,
    credentials_path: PathBuf,
    clock: Arc<dyn Clock>,
}

impl fmt::Debug for PairingManager {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PairingManager")
            .field("base_url", &self.base_url)
            .field("credentials_path", &self.credentials_path)
            .finish_non_exhaustive()
    }
}

impl PairingManager {
    pub fn new(
        base_url: impl Into<String>,
        key_store: Arc<dyn KeyStore>,
        credentials_path: impl Into<PathBuf>,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_string(),
            key_store,
            credentials_path: credentials_path.into(),
            clock,
        }
    }

    pub fn credentials_path(&self) -> &Path {
        &self.credentials_path
    }

    pub fn load_credentials(&self) -> Result<Option<PairedCredentials>, PairingError> {
        read_credentials_file(&self.credentials_path)
    }

    pub fn load_identity(&self) -> Result<Option<NodeIdentity>, PairingError> {
        let Some(bytes) = self.key_store.load_private_key()? else {
            return Ok(None);
        };
        Ok(Some(NodeIdentity::from_private_bytes(&bytes)))
    }

    /// Ask the Hub to pair this machine from a short code without touching the
    /// key store or credentials file yet. Callers that must run the key store
    /// off an async worker use this and then store the returned identity.
    pub async fn request_pair_with_code(
        &self,
        code: &str,
        platform: Platform,
        hostname: &str,
    ) -> Result<(PairedCredentials, NodeIdentity), PairingError> {
        let client = PairingClient::new(&self.base_url)?;
        let session = PairingSession::new(code, self.clock.as_ref());
        let identity = NodeIdentity::generate();
        let response = client
            .pair(&session, &identity, platform, hostname, self.clock.as_ref())
            .await?;
        let ws_url = match response.ws_url {
            Some(url) if !url.trim().is_empty() => url,
            _ => derive_ws_url(&self.base_url),
        };
        let credentials = PairedCredentials {
            machine_id: response.machine_id,
            hub_id: response.hub_id,
            hub_url: self.base_url.clone(),
            ws_url,
            hostname: hostname.to_string(),
        };
        Ok((credentials, identity))
    }

    /// Pair this machine from a short code: generate a key, submit pubkey/platform/
    /// hostname, store the private key and credentials locally.
    pub async fn pair_with_code(
        &self,
        code: &str,
        platform: Platform,
        hostname: &str,
    ) -> Result<PairedCredentials, PairingError> {
        let (credentials, identity) = self
            .request_pair_with_code(code, platform, hostname)
            .await?;
        self.key_store
            .store_private_key(&identity.private_bytes())?;
        if let Err(err) = self.save_credentials(&credentials) {
            let _ = self.key_store.delete_private_key();
            return Err(err);
        }
        Ok(credentials)
    }

    pub(crate) fn save_credentials(
        &self,
        credentials: &PairedCredentials,
    ) -> Result<(), PairingError> {
        let bytes = serde_json::to_vec_pretty(credentials)?;
        write_private_file(&self.credentials_path, &bytes)?;
        set_private_file_permissions(&self.credentials_path)?;
        Ok(())
    }

    /// Unpair: delete the private key and local credentials.
    pub fn unpair(&self) -> Result<(), PairingError> {
        let key_result = self.key_store.delete_private_key();
        let credentials_result = match std::fs::remove_file(&self.credentials_path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(PairingError::Io(err)),
        };
        key_result?;
        credentials_result
    }
}

fn derive_ws_url(base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    let replaced = if let Some(rest) = base.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = base.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        base.to_string()
    };
    format!("{replaced}/ws/node")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::ManualClock;
    use crate::identity::MemoryKeyStore;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::oneshot;

    async fn spawn_fake_hub(
        status: u16,
        body: String,
    ) -> (
        String,
        oneshot::Receiver<serde_json::Value>,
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
            let parsed: serde_json::Value = serde_json::from_slice(body_bytes).unwrap_or_default();
            let _ = tx.send(parsed);
            let reason = if status == 200 { "OK" } else { "Conflict" };
            let response = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = tcp.write_all(response.as_bytes()).await;
            let _ = tcp.shutdown().await;
        });
        (format!("http://127.0.0.1:{port}"), rx, task)
    }

    const SHARED_PAIRING_VECTORS_JSON: &str =
        include_str!("../../../packages/protocol/test-vectors/pairing-codes.json");

    #[derive(Deserialize)]
    struct PairingVectors {
        version: u32,
        alphabet: String,
        length: usize,
        valid: Vec<PairingValidVector>,
        invalid: Vec<PairingInvalidVector>,
    }

    #[derive(Deserialize)]
    struct PairingValidVector {
        input: String,
        normalized: String,
    }

    #[derive(Deserialize)]
    struct PairingInvalidVector {
        input: String,
        reason: String,
    }

    #[test]
    fn shared_pairing_code_vectors_match_typescript() {
        let vectors: PairingVectors = serde_json::from_str(SHARED_PAIRING_VECTORS_JSON)
            .expect("parse shared pairing vectors");
        assert_eq!(vectors.version, 1);
        assert_eq!(vectors.alphabet, PAIRING_CODE_ALPHABET);
        assert_eq!(vectors.length, PAIRING_CODE_LENGTH);
        for vector in vectors.valid {
            assert_eq!(normalize_pairing_code(&vector.input), vector.normalized);
            assert!(is_valid_pairing_code(&vector.input));
        }
        for vector in vectors.invalid {
            assert!(
                !is_valid_pairing_code(&vector.input),
                "accepted invalid pairing code {} ({})",
                vector.input,
                vector.reason
            );
        }
    }

    #[tokio::test]
    async fn pairs_against_local_fake_hub_and_unpairs() {
        let (base_url, req_rx, server) = spawn_fake_hub(
            200,
            serde_json::json!({
                "machine_id": "m_01TEST",
                "hub_id": "hub_main",
                "name": "mbp",
                "ws_url": "ws://127.0.0.1:9/ws/node"
            })
            .to_string(),
        )
        .await;

        let dir = tempfile::tempdir().expect("tempdir");
        let credentials_path = dir.path().join("config").join("credentials.json");
        let key_store = Arc::new(MemoryKeyStore::new());
        let clock = Arc::new(ManualClock::new(1_800_000_000_000));
        let manager = PairingManager::new(
            &base_url,
            key_store.clone(),
            &credentials_path,
            clock.clone(),
        );

        let creds = manager
            .pair_with_code("K7M9Q2X48RTV", Platform::Macos, "mbp.local")
            .await
            .expect("pair");
        assert_eq!(creds.machine_id, "m_01TEST");
        assert_eq!(creds.hub_id, "hub_main");
        assert_eq!(creds.ws_url, "ws://127.0.0.1:9/ws/node");
        assert_eq!(creds.hostname, "mbp.local");

        let request = tokio::time::timeout(Duration::from_secs(2), req_rx)
            .await
            .expect("request timeout")
            .expect("request");
        assert_eq!(request["code"], "K7M9Q2X48RTV");
        assert_eq!(request["platform"], "macos");
        assert_eq!(request["hostname"], "mbp.local");
        let pubkey = request["pubkey"].as_str().expect("pubkey");
        assert_eq!(pubkey.len(), 43);

        assert!(key_store.contains_key());
        let stored_identity = manager
            .load_identity()
            .expect("load identity")
            .expect("identity");
        assert_eq!(stored_identity.pubkey_b64url(), pubkey);
        assert_eq!(
            manager.load_credentials().expect("creds"),
            Some(creds.clone())
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&credentials_path)
                .expect("metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        manager.unpair().expect("unpair");
        assert!(!key_store.contains_key());
        assert!(!credentials_path.exists());
        assert!(manager.load_credentials().expect("creds").is_none());
        server.await.expect("server");
    }

    #[tokio::test]
    async fn expired_short_code_is_rejected_without_network() {
        let dir = tempfile::tempdir().expect("tempdir");
        let key_store = Arc::new(MemoryKeyStore::new());
        let clock = Arc::new(ManualClock::new(1_000_000));
        let manager = PairingManager::new(
            "http://127.0.0.1:9",
            key_store.clone(),
            dir.path().join("credentials.json"),
            clock.clone(),
        );
        let identity = NodeIdentity::from_private_bytes(&[1u8; 32]);
        let client = PairingClient::new("http://127.0.0.1:9").expect("client");
        let session = PairingSession::new("K7M9Q2X48RTV", clock.as_ref());
        clock.advance_ms(PAIRING_CODE_TTL_MS);
        assert!(session.is_expired(clock.as_ref()));
        let err = client
            .pair(&session, &identity, Platform::Macos, "host", clock.as_ref())
            .await
            .expect_err("expired");
        assert!(matches!(err, PairingError::Expired));
        let _ = manager;
        assert!(!key_store.contains_key());
    }

    #[tokio::test]
    async fn hub_rejection_does_not_store_keys() {
        let (base_url, _req_rx, server) = spawn_fake_hub(
            409,
            serde_json::json!({ "error": "pairing code expired or already used" }).to_string(),
        )
        .await;
        let dir = tempfile::tempdir().expect("tempdir");
        let key_store = Arc::new(MemoryKeyStore::new());
        let clock = Arc::new(ManualClock::new(123));
        let manager = PairingManager::new(
            &base_url,
            key_store.clone(),
            dir.path().join("credentials.json"),
            clock,
        );
        let err = manager
            .pair_with_code("BAD0C0DE2345", Platform::Linux, "linuxbox")
            .await
            .expect_err("rejected");
        assert!(matches!(err, PairingError::Hub { status: 409, .. }));
        assert!(!key_store.contains_key());
        assert!(!dir.path().join("credentials.json").exists());
        server.await.expect("server");
    }

    #[tokio::test]
    async fn refuses_redirects_without_contacting_target_or_storing_keys() {
        let target = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("target listen");
        let target_port = target.local_addr().expect("target addr").port();
        let mut target_task = tokio::spawn(async move {
            if let Ok((mut tcp, _)) = target.accept().await {
                let mut buf = [0u8; 2048];
                let _ = tcp.read(&mut buf).await;
                let body = serde_json::json!({
                    "machine_id": "m_redirected",
                    "hub_id": "hub_main"
                })
                .to_string();
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = tcp.write_all(response.as_bytes()).await;
                let _ = tcp.shutdown().await;
            }
        });
        let redirect_listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("redirect listen");
        let redirect_port = redirect_listener
            .local_addr()
            .expect("redirect addr")
            .port();
        let redirect_task = tokio::spawn(async move {
            let (mut tcp, _) = redirect_listener.accept().await.expect("redirect accept");
            let mut buf = [0u8; 2048];
            let _ = tcp.read(&mut buf).await;
            let response = format!(
                "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://127.0.0.1:{target_port}/api/machines/pair\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            let _ = tcp.write_all(response.as_bytes()).await;
            let _ = tcp.shutdown().await;
        });

        let dir = tempfile::tempdir().expect("tempdir");
        let credentials_path = dir.path().join("config").join("credentials.json");
        let key_store = Arc::new(MemoryKeyStore::new());
        let clock = Arc::new(ManualClock::new(1_800_000_000_000));
        let manager = PairingManager::new(
            format!("http://127.0.0.1:{redirect_port}"),
            key_store.clone(),
            &credentials_path,
            clock,
        );

        let err = manager
            .pair_with_code("K7M9Q2X48RTV", Platform::Macos, "mbp.local")
            .await
            .expect_err("redirect must be refused");
        assert!(matches!(err, PairingError::Redirect { status: 307 }));
        assert!(!key_store.contains_key());
        assert!(!credentials_path.exists());
        redirect_task.await.expect("redirect server");
        let contacted = tokio::time::timeout(Duration::from_millis(150), &mut target_task).await;
        target_task.abort();
        assert!(
            contacted.is_err(),
            "redirect target must never be contacted"
        );
    }

    struct EnvGuard {
        saved: Vec<(&'static str, Option<std::ffi::OsString>)>,
    }

    impl EnvGuard {
        fn set(values: &[(&'static str, Option<&str>)]) -> Self {
            let mut saved = Vec::with_capacity(values.len());
            for (key, value) in values {
                saved.push((*key, std::env::var_os(key)));
                // SAFETY: this test holds ENV_LOCK, and saves/restores every
                // variable it changes.
                unsafe {
                    match value {
                        Some(value) => std::env::set_var(key, value),
                        None => std::env::remove_var(key),
                    }
                }
            }
            Self { saved }
        }
    }

    impl Drop for EnvGuard {
        fn drop(&mut self) {
            for (key, value) in self.saved.drain(..) {
                // SAFETY: same lock as set(); restoring the original values.
                unsafe {
                    match value {
                        Some(value) => std::env::set_var(key, value),
                        None => std::env::remove_var(key),
                    }
                }
            }
        }
    }

    #[tokio::test]
    async fn pairing_still_uses_the_http_proxy() {
        static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _lock = ENV_LOCK.lock().expect("env lock");

        let (proxy_url, req_rx, server) = spawn_fake_hub(
            200,
            serde_json::json!({
                "machine_id": "m_proxy",
                "hub_id": "hub_main"
            })
            .to_string(),
        )
        .await;
        let _env = EnvGuard::set(&[
            ("HTTP_PROXY", Some(&proxy_url)),
            ("http_proxy", Some(&proxy_url)),
            ("HTTPS_PROXY", None),
            ("https_proxy", None),
            ("ALL_PROXY", None),
            ("all_proxy", None),
            ("NO_PROXY", Some("127.0.0.1,localhost")),
            ("no_proxy", Some("127.0.0.1,localhost")),
        ]);

        let dir = tempfile::tempdir().expect("tempdir");
        let key_store = Arc::new(MemoryKeyStore::new());
        let clock = Arc::new(ManualClock::new(1_800_000_000_000));
        let manager = PairingManager::new(
            "http://hub.example.test:1234",
            key_store.clone(),
            dir.path().join("credentials.json"),
            clock,
        );
        let creds = manager
            .pair_with_code("PR0XY1234567", Platform::Macos, "mbp.local")
            .await
            .expect("pair through proxy");
        assert_eq!(creds.machine_id, "m_proxy");
        let request = tokio::time::timeout(Duration::from_secs(2), req_rx)
            .await
            .expect("proxy request timeout")
            .expect("proxy request");
        assert_eq!(request["code"], "PR0XY1234567");
        server.await.expect("proxy server");
    }
}
