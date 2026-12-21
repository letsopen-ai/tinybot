//! Ed25519 node identity, canonical challenge signing (`nonce || machine_id || hub_id`),
//! and SHA-256 `tools_hash` computation matching `spikes/g-net-wss/hub/src/crypto.ts`.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::{Signer, SigningKey, Verifier, VerifyingKey};
use rand::rngs::OsRng;
use sha2::{Digest, Sha256};
use tinybots_protocol::ToolDescriptor;

#[derive(Clone)]
pub struct NodeIdentity {
    signing_key: SigningKey,
}

impl NodeIdentity {
    pub fn generate() -> Self {
        let signing_key = SigningKey::generate(&mut OsRng);
        Self { signing_key }
    }

    pub fn verifying_key(&self) -> VerifyingKey {
        self.signing_key.verifying_key()
    }

    /// 32-byte raw Ed25519 public key encoded as unpadded base64url.
    pub fn pubkey_b64url(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.verifying_key().to_bytes())
    }

    /// Signs `nonce || machine_id || hub_id` (v7 §6.2) and returns unpadded base64url signature.
    pub fn sign_challenge(&self, nonce: &str, machine_id: &str, hub_id: &str) -> String {
        let mut payload = Vec::with_capacity(nonce.len() + machine_id.len() + hub_id.len());
        payload.extend_from_slice(nonce.as_bytes());
        payload.extend_from_slice(machine_id.as_bytes());
        payload.extend_from_slice(hub_id.as_bytes());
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
        let Ok(sig_bytes) = URL_SAFE_NO_PAD.decode(sig_b64url) else {
            return false;
        };
        let Ok(sig) = ed25519_dalek::Signature::from_slice(&sig_bytes) else {
            return false;
        };
        let mut payload = Vec::with_capacity(nonce.len() + machine_id.len() + hub_id.len());
        payload.extend_from_slice(nonce.as_bytes());
        payload.extend_from_slice(machine_id.as_bytes());
        payload.extend_from_slice(hub_id.as_bytes());
        self.verifying_key().verify(&payload, &sig).is_ok()
    }
}

/// Deterministic `sha256:<hex>` hash for a machine's reported tool list (`tool_sets` dedup).
pub fn compute_tools_hash(tools: &[ToolDescriptor]) -> String {
    let serialized = serde_json::to_string(tools).unwrap_or_else(|_| "[]".to_string());
    let mut hasher = Sha256::new();
    hasher.update(serialized.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    format!("sha256:{hex}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ed25519_challenge_round_trip() {
        let id = NodeIdentity::generate();
        let sig = id.sign_challenge("nonce_abc", "m_mbp", "hub_main");
        assert!(id.verify_challenge("nonce_abc", "m_mbp", "hub_main", &sig));
        assert!(!id.verify_challenge("nonce_abc", "m_win", "hub_main", &sig));
        assert!(!id.verify_challenge("nonce_abc", "m_mbp", "hub_other", &sig));
    }
}
