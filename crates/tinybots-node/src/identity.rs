//! Ed25519 node identity, OS keystore storage with a 0600-file fallback, and
//! canonical challenge signing (`nonce || machine_id || hub_id`, design v7 §6.2).

use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signer, SigningKey, Verifier, VerifyingKey};
use rand::rngs::OsRng;
use sha2::{Digest, Sha256};
use tinybots_protocol::ToolDescriptor;

use crate::fsutil::{set_private_file_permissions, write_private_file};

pub const PRIVATE_KEY_LEN: usize = 32;
pub const KEYCHAIN_SERVICE: &str = "ai.letsopen.tinybots";
/// Service name written by a pre-rebrand build. `MigratingKeyStore` reads it
/// once and re-saves the same pairing key under `KEYCHAIN_SERVICE`.
pub const LEGACY_KEYCHAIN_SERVICE: &str = "ai.letsopen.tinybot";
pub const KEYCHAIN_ACCOUNT: &str = "node-ed25519-private-key";

#[derive(Clone)]
pub struct NodeIdentity {
    signing_key: SigningKey,
}

impl fmt::Debug for NodeIdentity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NodeIdentity")
            .field("pubkey", &self.pubkey_b64url())
            .finish_non_exhaustive()
    }
}

impl NodeIdentity {
    pub fn generate() -> Self {
        Self {
            signing_key: SigningKey::generate(&mut OsRng),
        }
    }

    pub fn from_private_bytes(bytes: &[u8; PRIVATE_KEY_LEN]) -> Self {
        Self {
            signing_key: SigningKey::from_bytes(bytes),
        }
    }

    pub fn private_bytes(&self) -> [u8; PRIVATE_KEY_LEN] {
        self.signing_key.to_bytes()
    }

    pub fn verifying_key(&self) -> VerifyingKey {
        self.signing_key.verifying_key()
    }

    /// 32-byte raw Ed25519 public key encoded as unpadded base64url.
    pub fn pubkey_b64url(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.verifying_key().to_bytes())
    }

    /// Signs `nonce || machine_id || hub_id` and returns unpadded base64url.
    pub fn sign_challenge(&self, nonce: &str, machine_id: &str, hub_id: &str) -> String {
        let payload = challenge_payload(nonce, machine_id, hub_id);
        let sig = self.signing_key.sign(&payload);
        URL_SAFE_NO_PAD.encode(sig.to_bytes())
    }

    pub fn verify_challenge(
        &self,
        nonce: &str,
        machine_id: &str,
        hub_id: &str,
        sig_b64url: &str,
    ) -> bool {
        self.verifying_key()
            .verify_challenge(nonce, machine_id, hub_id, sig_b64url)
    }
}

fn challenge_payload(nonce: &str, machine_id: &str, hub_id: &str) -> Vec<u8> {
    let mut payload = Vec::with_capacity(nonce.len() + machine_id.len() + hub_id.len());
    payload.extend_from_slice(nonce.as_bytes());
    payload.extend_from_slice(machine_id.as_bytes());
    payload.extend_from_slice(hub_id.as_bytes());
    payload
}

pub trait ChallengeVerifier {
    fn verify_challenge(
        &self,
        nonce: &str,
        machine_id: &str,
        hub_id: &str,
        sig_b64url: &str,
    ) -> bool;
}

impl ChallengeVerifier for VerifyingKey {
    fn verify_challenge(
        &self,
        nonce: &str,
        machine_id: &str,
        hub_id: &str,
        sig_b64url: &str,
    ) -> bool {
        let Ok(sig_bytes) = URL_SAFE_NO_PAD.decode(sig_b64url) else {
            return false;
        };
        let Ok(sig) = ed25519_dalek::Signature::from_slice(&sig_bytes) else {
            return false;
        };
        self.verify(&challenge_payload(nonce, machine_id, hub_id), &sig)
            .is_ok()
    }
}

/// Deterministic `sha256:<hex>` hash for a machine's reported tool list.
pub fn compute_tools_hash(tools: &[ToolDescriptor]) -> String {
    let serialized = serde_json::to_string(tools).unwrap_or_else(|_| "[]".to_string());
    let mut hasher = Sha256::new();
    hasher.update(serialized.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(71);
    hex.push_str("sha256:");
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

#[derive(Debug)]
pub enum KeyStoreError {
    Io(std::io::Error),
    Keychain(String),
    InvalidKeyLength(usize),
    Unsupported(String),
}
impl fmt::Display for KeyStoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(err) => write!(f, "keystore I/O error: {err}"),
            Self::Keychain(msg) => write!(f, "OS keychain error: {msg}"),
            Self::InvalidKeyLength(len) => write!(f, "invalid private key length {len}"),
            Self::Unsupported(msg) => write!(f, "keystore unsupported: {msg}"),
        }
    }
}

impl std::error::Error for KeyStoreError {}

impl From<std::io::Error> for KeyStoreError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value)
    }
}

/// Private-key persistence boundary. Tests inject an in-memory fake.
pub trait KeyStore: Send + Sync {
    fn store_private_key(&self, key: &[u8; PRIVATE_KEY_LEN]) -> Result<(), KeyStoreError>;
    fn load_private_key(&self) -> Result<Option<[u8; PRIVATE_KEY_LEN]>, KeyStoreError>;
    fn delete_private_key(&self) -> Result<(), KeyStoreError>;
}

/// 0600-file fallback (used when the OS keystore is unavailable).
#[derive(Debug, Clone)]
pub struct FileKeyStore {
    path: PathBuf,
}

impl FileKeyStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl KeyStore for FileKeyStore {
    fn store_private_key(&self, key: &[u8; PRIVATE_KEY_LEN]) -> Result<(), KeyStoreError> {
        write_private_file(&self.path, key)?;
        Ok(())
    }

    fn load_private_key(&self) -> Result<Option<[u8; PRIVATE_KEY_LEN]>, KeyStoreError> {
        match std::fs::read(&self.path) {
            Ok(bytes) => {
                let arr: [u8; PRIVATE_KEY_LEN] = bytes
                    .as_slice()
                    .try_into()
                    .map_err(|_| KeyStoreError::InvalidKeyLength(bytes.len()))?;
                Ok(Some(arr))
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err.into()),
        }
    }

    fn delete_private_key(&self) -> Result<(), KeyStoreError> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err.into()),
        }
    }
}

/// Operating-system keychain store (macOS Keychain, Windows Credential Manager,
/// Linux Secret Service via `keyring`).
#[derive(Debug, Clone)]
pub struct OsKeyStore {
    service: String,
    account: String,
}

impl Default for OsKeyStore {
    fn default() -> Self {
        Self::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
    }
}

impl OsKeyStore {
    pub fn new(service: impl Into<String>, account: impl Into<String>) -> Self {
        Self {
            service: service.into(),
            account: account.into(),
        }
    }

    fn entry(&self) -> Result<keyring::Entry, KeyStoreError> {
        keyring::Entry::new(&self.service, &self.account).map_err(keychain_error)
    }

    /// Writes, reads back and deletes one throwaway entry with a separate
    /// account name. Used by `--self-check` to prove the OS credential store
    /// actually works on this machine instead of assuming it does.
    pub fn probe(&self) -> Result<(), KeyStoreError> {
        let probe = Self::new(self.service.clone(), format!("{}-self-check", self.account));
        let entry = probe.entry()?;
        let secret = b"tinybots-self-check";
        entry.set_secret(secret).map_err(keychain_error)?;
        let read = entry.get_secret().map_err(keychain_error)?;
        let matches = read == secret;
        let _ = entry.delete_credential();
        if matches {
            Ok(())
        } else {
            Err(KeyStoreError::Keychain(
                "the OS credential store returned a different value".to_string(),
            ))
        }
    }
}

/// Turns a keyring failure into plain words. A missing credential store is
/// reported with what the user can do; it is never silently replaced by a
/// plain file on Windows or Linux.
fn keychain_error(err: keyring::Error) -> KeyStoreError {
    if matches!(err, keyring::Error::NoDefaultStore) {
        return KeyStoreError::Keychain(keystore_unavailable_message().to_string());
    }
    KeyStoreError::Keychain(err.to_string())
}

/// What to tell the owner when the OS credential store is not available.
pub const fn keystore_unavailable_message() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "The macOS Keychain is not available right now, so tinybots cannot save its pairing key. Unlock the login keychain and try again."
    }
    #[cfg(windows)]
    {
        "The Windows Credential Manager is not available right now, so tinybots cannot save its pairing key. Sign in to Windows with this account and try again. tinybots never writes the key to a plain file."
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        "The Secret Service is not available, so tinybots cannot save its pairing key. Start a Secret Service provider such as gnome-keyring or KWallet in this desktop session, then pair again. tinybots never writes the key to a plain file."
    }
    #[cfg(not(any(unix, windows)))]
    {
        "This computer has no supported credential store, so tinybots cannot save its pairing key. tinybots never writes the key to a plain file."
    }
}

impl KeyStore for OsKeyStore {
    fn store_private_key(&self, key: &[u8; PRIVATE_KEY_LEN]) -> Result<(), KeyStoreError> {
        let entry = self.entry()?;
        entry.set_secret(key).map_err(keychain_error)
    }

    fn load_private_key(&self) -> Result<Option<[u8; PRIVATE_KEY_LEN]>, KeyStoreError> {
        let entry = self.entry()?;
        match entry.get_secret() {
            Ok(bytes) => {
                let arr: [u8; PRIVATE_KEY_LEN] = bytes
                    .as_slice()
                    .try_into()
                    .map_err(|_| KeyStoreError::InvalidKeyLength(bytes.len()))?;
                Ok(Some(arr))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(keychain_error(err)),
        }
    }

    fn delete_private_key(&self) -> Result<(), KeyStoreError> {
        let entry = self.entry()?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(keychain_error(err)),
        }
    }
}

/// Reads a pre-rebrand credential-store entry once and re-saves it under the
/// current service name, so installing tinybots over tinyBot keeps the machine
/// paired when the OS permits the read. A failed best-effort write still returns
/// the existing key so the pairing keeps working.
pub struct MigratingKeyStore {
    current: Arc<dyn KeyStore>,
    legacy: Arc<dyn KeyStore>,
}

impl fmt::Debug for MigratingKeyStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MigratingKeyStore").finish_non_exhaustive()
    }
}

impl MigratingKeyStore {
    pub fn new(current: Arc<dyn KeyStore>, legacy: Arc<dyn KeyStore>) -> Self {
        Self { current, legacy }
    }
}

impl KeyStore for MigratingKeyStore {
    fn store_private_key(&self, key: &[u8; PRIVATE_KEY_LEN]) -> Result<(), KeyStoreError> {
        self.current.store_private_key(key)?;
        let _ = self.legacy.delete_private_key();
        Ok(())
    }

    fn load_private_key(&self) -> Result<Option<[u8; PRIVATE_KEY_LEN]>, KeyStoreError> {
        if let Some(key) = self.current.load_private_key()? {
            return Ok(Some(key));
        }
        let Some(key) = self.legacy.load_private_key()? else {
            return Ok(None);
        };
        if self.current.store_private_key(&key).is_ok() {
            let _ = self.legacy.delete_private_key();
        }
        Ok(Some(key))
    }

    fn delete_private_key(&self) -> Result<(), KeyStoreError> {
        let current = self.current.delete_private_key();
        let legacy = self.legacy.delete_private_key();
        match (current, legacy) {
            (Err(err), _) => Err(err),
            (_, Err(err)) => Err(err),
            _ => Ok(()),
        }
    }
}

fn migrating_primary() -> Arc<dyn KeyStore> {
    Arc::new(MigratingKeyStore::new(
        Arc::new(OsKeyStore::default()),
        Arc::new(OsKeyStore::new(LEGACY_KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)),
    ))
}

/// OS keystore first, 0600 file fallback behind the same `KeyStore` trait.
pub struct FallbackKeyStore {
    primary: Arc<dyn KeyStore>,
    fallback: Arc<dyn KeyStore>,
}

impl fmt::Debug for FallbackKeyStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FallbackKeyStore").finish_non_exhaustive()
    }
}

impl FallbackKeyStore {
    pub fn new(primary: Arc<dyn KeyStore>, fallback: Arc<dyn KeyStore>) -> Self {
        Self { primary, fallback }
    }

    /// Use the OS keystore with a 0600 file at `fallback_path`.
    pub fn system(fallback_path: impl Into<PathBuf>) -> Self {
        Self {
            primary: migrating_primary(),
            fallback: Arc::new(FileKeyStore::new(fallback_path)),
        }
    }

    pub fn file_fallback(fallback_path: impl Into<PathBuf>) -> Self {
        Self {
            primary: migrating_primary(),
            fallback: Arc::new(FileKeyStore::new(fallback_path)),
        }
    }
}

/// The production key store for this platform. macOS keeps its OS keychain with
/// the existing 0600 file fallback. Windows and Linux must use the Windows
/// Credential Manager or the Secret Service only: when that store is missing the
/// app reports it plainly and never writes the key to a plain file.
pub fn system_key_store(fallback_path: impl Into<PathBuf>) -> Arc<dyn KeyStore> {
    #[cfg(target_os = "macos")]
    {
        Arc::new(FallbackKeyStore::system(fallback_path))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = fallback_path.into();
        migrating_primary()
    }
}

impl KeyStore for FallbackKeyStore {
    fn store_private_key(&self, key: &[u8; PRIVATE_KEY_LEN]) -> Result<(), KeyStoreError> {
        match self.primary.store_private_key(key) {
            Ok(()) => {
                // If a previous fallback copy cannot be removed, overwrite it
                // with the new key: load prefers the file, so a leftover old
                // file key must never beat the new primary key.
                if self.fallback.delete_private_key().is_err() {
                    self.fallback.store_private_key(key)?;
                }
                Ok(())
            }
            Err(_) => self.fallback.store_private_key(key),
        }
    }

    fn load_private_key(&self) -> Result<Option<[u8; PRIVATE_KEY_LEN]>, KeyStoreError> {
        // The file is written only when the primary failed, so when both exist
        // it belongs to the current pairing (for example after re-pairing while
        // the keychain was denied and a later launch can read the old keychain
        // entry again). Prefer it and avoid prompting the primary at all.
        match self.fallback.load_private_key() {
            Ok(Some(key)) => Ok(Some(key)),
            Ok(None) => self.primary.load_private_key(),
            // A readable fallback file that cannot be parsed is still the
            // current pairing's storage; never fall back to a stale primary.
            Err(err) => Err(err),
        }
    }

    fn delete_private_key(&self) -> Result<(), KeyStoreError> {
        let primary_result = self.primary.delete_private_key();
        let fallback_result = self.fallback.delete_private_key();
        match (primary_result, fallback_result) {
            (_, Err(err)) => Err(err),
            // A denied keychain deletion must not block clearing local
            // credentials; the next successful store overwrites the old
            // keychain entry, and a fallback key always takes precedence.
            (Err(_), Ok(())) => Ok(()),
            (Ok(()), Ok(())) => Ok(()),
        }
    }
}

/// In-memory keystore for tests and injected fakes; never touches the real keychain.
#[derive(Debug, Default)]
pub struct MemoryKeyStore {
    key: Mutex<Option<[u8; PRIVATE_KEY_LEN]>>,
}

impl MemoryKeyStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn contains_key(&self) -> bool {
        self.key.lock().map(|k| k.is_some()).unwrap_or(false)
    }
}

impl KeyStore for MemoryKeyStore {
    fn store_private_key(&self, key: &[u8; PRIVATE_KEY_LEN]) -> Result<(), KeyStoreError> {
        let mut guard = self
            .key
            .lock()
            .map_err(|_| KeyStoreError::Keychain("memory keystore poisoned".to_string()))?;
        *guard = Some(*key);
        Ok(())
    }

    fn load_private_key(&self) -> Result<Option<[u8; PRIVATE_KEY_LEN]>, KeyStoreError> {
        let guard = self
            .key
            .lock()
            .map_err(|_| KeyStoreError::Keychain("memory keystore poisoned".to_string()))?;
        Ok(*guard)
    }

    fn delete_private_key(&self) -> Result<(), KeyStoreError> {
        let mut guard = self
            .key
            .lock()
            .map_err(|_| KeyStoreError::Keychain("memory keystore poisoned".to_string()))?;
        *guard = None;
        Ok(())
    }
}

pub fn load_identity(store: &dyn KeyStore) -> Result<Option<NodeIdentity>, KeyStoreError> {
    Ok(store
        .load_private_key()?
        .map(|bytes| NodeIdentity::from_private_bytes(&bytes)))
}

pub fn generate_and_store_identity(store: &dyn KeyStore) -> Result<NodeIdentity, KeyStoreError> {
    let identity = NodeIdentity::generate();
    store.store_private_key(&identity.private_bytes())?;
    Ok(identity)
}

/// Ensure an existing file has private 0600 permissions (used by tests and diagnostics).
pub fn harden_private_file(path: &Path) -> Result<(), KeyStoreError> {
    Ok(set_private_file_permissions(path)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn challenge_signature_binds_nonce_machine_and_hub() {
        let identity = NodeIdentity::from_private_bytes(&[7u8; 32]);
        let sig = identity.sign_challenge("nonce_abc", "m_mbp", "hub_main");
        assert!(identity.verify_challenge("nonce_abc", "m_mbp", "hub_main", &sig));
        assert!(!identity.verify_challenge("nonce_other", "m_mbp", "hub_main", &sig));
        assert!(!identity.verify_challenge("nonce_abc", "m_win", "hub_main", &sig));
        assert!(!identity.verify_challenge("nonce_abc", "m_mbp", "hub_other", &sig));
        assert!(sig.len() <= 86 && !sig.ends_with('='));
    }

    #[test]
    fn private_bytes_round_trip_and_pubkey_is_base64url() {
        let identity = NodeIdentity::generate();
        let bytes = identity.private_bytes();
        let restored = NodeIdentity::from_private_bytes(&bytes);
        assert_eq!(identity.pubkey_b64url(), restored.pubkey_b64url());
        assert_eq!(identity.pubkey_b64url().len(), 43);
        assert!(URL_SAFE_NO_PAD.decode(identity.pubkey_b64url()).is_ok());
    }

    #[test]
    fn file_keystore_round_trip_permissions_and_delete() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("nested").join("node.key");
        let store = FileKeyStore::new(&path);
        assert!(store.load_private_key().expect("load").is_none());

        let key = [9u8; PRIVATE_KEY_LEN];
        store.store_private_key(&key).expect("store");
        assert_eq!(store.load_private_key().expect("load"), Some(key));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path)
                .expect("metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        store.delete_private_key().expect("delete");
        assert!(!path.exists());
        assert!(store.load_private_key().expect("load").is_none());
        store.delete_private_key().expect("idempotent delete");
    }

    #[test]
    fn memory_keystore_lifecycle() {
        let store = MemoryKeyStore::new();
        assert!(!store.contains_key());
        let key = [3u8; PRIVATE_KEY_LEN];
        store.store_private_key(&key).expect("store");
        assert_eq!(store.load_private_key().expect("load"), Some(key));
        store.delete_private_key().expect("delete");
        assert!(!store.contains_key());
    }

    #[test]
    fn tools_hash_is_deterministic() {
        let empty = compute_tools_hash(&[]);
        assert_eq!(empty, compute_tools_hash(&[]));
        assert!(empty.starts_with("sha256:"));
        assert_eq!(empty.len(), 7 + 64);
    }
    #[derive(Debug, Default)]
    struct SwitchableStore {
        key: Mutex<Option<[u8; PRIVATE_KEY_LEN]>>,
        fail: std::sync::atomic::AtomicBool,
    }

    impl SwitchableStore {
        fn with_key(key: [u8; PRIVATE_KEY_LEN]) -> Self {
            Self {
                key: Mutex::new(Some(key)),
                fail: std::sync::atomic::AtomicBool::new(false),
            }
        }

        fn set_fail(&self, fail: bool) {
            self.fail.store(fail, std::sync::atomic::Ordering::SeqCst);
        }

        fn key(&self) -> Option<[u8; PRIVATE_KEY_LEN]> {
            *self.key.lock().expect("key")
        }
    }

    impl KeyStore for SwitchableStore {
        fn store_private_key(&self, key: &[u8; PRIVATE_KEY_LEN]) -> Result<(), KeyStoreError> {
            if self.fail.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(KeyStoreError::Keychain("denied".to_string()));
            }
            *self.key.lock().expect("key") = Some(*key);
            Ok(())
        }

        fn load_private_key(&self) -> Result<Option<[u8; PRIVATE_KEY_LEN]>, KeyStoreError> {
            if self.fail.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(KeyStoreError::Keychain("denied".to_string()));
            }
            Ok(*self.key.lock().expect("key"))
        }

        fn delete_private_key(&self) -> Result<(), KeyStoreError> {
            if self.fail.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(KeyStoreError::Keychain("denied".to_string()));
            }
            *self.key.lock().expect("key") = None;
            Ok(())
        }
    }

    #[test]
    fn migrating_store_keeps_the_pairing_key_from_the_legacy_service() {
        let key = [7u8; PRIVATE_KEY_LEN];
        let current = Arc::new(MemoryKeyStore::new());
        let legacy = Arc::new(MemoryKeyStore::new());
        legacy.store_private_key(&key).expect("legacy key");
        let store = MigratingKeyStore::new(current.clone(), legacy.clone());

        assert_eq!(store.load_private_key().expect("load"), Some(key));
        assert!(
            current.contains_key(),
            "the key is re-saved under the new service"
        );
        assert!(!legacy.contains_key(), "the legacy entry is removed");
    }

    #[test]
    fn migrating_store_prefers_the_current_service() {
        let current_key = [8u8; PRIVATE_KEY_LEN];
        let legacy_key = [9u8; PRIVATE_KEY_LEN];
        let current = Arc::new(MemoryKeyStore::new());
        let legacy = Arc::new(MemoryKeyStore::new());
        current
            .store_private_key(&current_key)
            .expect("current key");
        legacy.store_private_key(&legacy_key).expect("legacy key");
        let store = MigratingKeyStore::new(current.clone(), legacy.clone());

        assert_eq!(store.load_private_key().expect("load"), Some(current_key));
        store.delete_private_key().expect("delete");
        assert!(!current.contains_key());
        assert!(!legacy.contains_key());
    }

    #[test]
    fn fallback_store_prefers_current_file_key_over_stale_primary_key() {
        let old_key = [1u8; PRIVATE_KEY_LEN];
        let new_key = [2u8; PRIVATE_KEY_LEN];
        let primary = Arc::new(SwitchableStore::with_key(old_key));
        let fallback = Arc::new(MemoryKeyStore::new());
        let store = FallbackKeyStore::new(primary.clone(), fallback);
        fallback_check(&store, &primary, old_key);

        primary.set_fail(true);
        store.store_private_key(&new_key).expect("fallback store");

        // The denied primary now becomes readable again and still holds the old
        // key; the current pairing's fallback key must win.
        primary.set_fail(false);
        assert_eq!(store.load_private_key().expect("load"), Some(new_key));
        assert_eq!(primary.key(), Some(old_key));
    }

    fn fallback_check(
        store: &FallbackKeyStore,
        primary: &SwitchableStore,
        expected: [u8; PRIVATE_KEY_LEN],
    ) {
        assert_eq!(store.load_private_key().expect("load"), Some(expected));
        assert_eq!(primary.key(), Some(expected));
    }

    #[test]
    fn fallback_store_old_install_uses_primary_without_migration_and_clears_on_store() {
        let key = [3u8; PRIVATE_KEY_LEN];
        let primary = Arc::new(SwitchableStore::with_key(key));
        let fallback = Arc::new(MemoryKeyStore::new());
        let store = FallbackKeyStore::new(primary.clone(), fallback.clone());
        assert_eq!(store.load_private_key().expect("load"), Some(key));
        assert!(!fallback.contains_key());

        primary.set_fail(true);
        let replacement = [4u8; PRIVATE_KEY_LEN];
        store.store_private_key(&replacement).expect("fallback");
        assert!(fallback.contains_key());
        primary.set_fail(false);
        store.store_private_key(&replacement).expect("primary");
        assert!(
            !fallback.contains_key(),
            "primary store removes fallback copy"
        );
    }

    #[test]
    fn fallback_store_delete_clears_file_even_when_primary_denies_and_load_reports_denial() {
        let key = [5u8; PRIVATE_KEY_LEN];
        let primary = Arc::new(SwitchableStore::with_key(key));
        let fallback = Arc::new(MemoryKeyStore::new());
        let store = FallbackKeyStore::new(primary.clone(), fallback.clone());

        primary.set_fail(true);
        assert!(store.load_private_key().is_err(), "denial is reported");
        fallback.store_private_key(&key).expect("fallback key");
        assert_eq!(store.load_private_key().expect("load"), Some(key));
        store
            .delete_private_key()
            .expect("delete tolerates denied primary");
        assert!(!fallback.contains_key());
        assert_eq!(primary.key(), Some(key), "primary deletion was denied");
        assert!(store.load_private_key().is_err());
    }

    #[derive(Debug, Default)]
    struct DeleteFailsStore {
        key: Mutex<Option<[u8; PRIVATE_KEY_LEN]>>,
        fail_store: std::sync::atomic::AtomicBool,
    }

    impl DeleteFailsStore {
        fn with_key(key: [u8; PRIVATE_KEY_LEN]) -> Self {
            Self {
                key: Mutex::new(Some(key)),
                fail_store: std::sync::atomic::AtomicBool::new(false),
            }
        }

        fn set_fail_store(&self, fail: bool) {
            self.fail_store
                .store(fail, std::sync::atomic::Ordering::SeqCst);
        }

        fn key(&self) -> Option<[u8; PRIVATE_KEY_LEN]> {
            *self.key.lock().expect("key")
        }
    }

    impl KeyStore for DeleteFailsStore {
        fn store_private_key(&self, key: &[u8; PRIVATE_KEY_LEN]) -> Result<(), KeyStoreError> {
            if self.fail_store.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(KeyStoreError::Io(std::io::Error::other("store failed")));
            }
            *self.key.lock().expect("key") = Some(*key);
            Ok(())
        }

        fn load_private_key(&self) -> Result<Option<[u8; PRIVATE_KEY_LEN]>, KeyStoreError> {
            Ok(*self.key.lock().expect("key"))
        }

        fn delete_private_key(&self) -> Result<(), KeyStoreError> {
            Err(KeyStoreError::Io(std::io::Error::other(
                "fallback delete failed",
            )))
        }
    }

    #[test]
    fn fallback_store_overwrites_file_when_primary_succeeds_but_file_delete_fails() {
        let old_key = [6u8; PRIVATE_KEY_LEN];
        let new_key = [7u8; PRIVATE_KEY_LEN];
        let primary = Arc::new(SwitchableStore::default());
        let fallback = Arc::new(DeleteFailsStore::with_key(old_key));
        let store = FallbackKeyStore::new(primary.clone(), fallback.clone());

        store
            .store_private_key(&new_key)
            .expect("overwrite fallback");
        assert_eq!(fallback.key(), Some(new_key));
        assert_eq!(primary.key(), Some(new_key));
        assert_eq!(store.load_private_key().expect("load"), Some(new_key));
    }

    #[test]
    fn fallback_store_reports_error_when_stale_file_cannot_be_deleted_or_overwritten() {
        let old_key = [8u8; PRIVATE_KEY_LEN];
        let new_key = [9u8; PRIVATE_KEY_LEN];
        let primary = Arc::new(SwitchableStore::default());
        let fallback = Arc::new(DeleteFailsStore::with_key(old_key));
        fallback.set_fail_store(true);
        let store = FallbackKeyStore::new(primary, fallback);

        assert!(store.store_private_key(&new_key).is_err());
        assert_eq!(store.load_private_key().expect("load"), Some(old_key));
    }
}
