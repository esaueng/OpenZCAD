//! Tauri commands for the desktop device keys (ADR-024, "Unlock and
//! devices"). The keys live in the macOS Keychain; the renderer gets public
//! keys, signatures, ECDH and ML-KEM secrets, never private key bytes. The
//! logic, its input validation and its tests are in the
//! `openzcad-device-keys` crate.
//!
//! The post-quantum commands (ADR-024, post-quantum migration, stage (b))
//! give an existing key id ML-KEM-768 and ML-DSA-65 halves, decapsulate and
//! sign with them. The web app uses them, behind `E2EE_PQ_SWITCH_ENABLED`,
//! for its Seal 2 account-key unlock and hybrid approval grants
//! (`keychainDeviceKeys.ts`, `pqDeviceKeys.ts`); the seeds never cross.

use openzcad_device_keys as keys;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeDeviceKeys {
    key_id: String,
    signing_public_key: Vec<u8>,
    unlock_public_key: Vec<u8>,
}

/// A key id's post-quantum public keys: the 1184-byte ML-KEM-768
/// encapsulation key and the 1952-byte ML-DSA-65 public key.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeDevicePqKeys {
    ml_kem_public_key: Vec<u8>,
    ml_dsa_public_key: Vec<u8>,
}

impl From<keys::DevicePqPublics> for NativeDevicePqKeys {
    fn from(publics: keys::DevicePqPublics) -> Self {
        NativeDevicePqKeys {
            ml_kem_public_key: publics.ml_kem_public_key,
            ml_dsa_public_key: publics.ml_dsa_public_key,
        }
    }
}

/// A failed creation. `key_id` names Keychain keys it could not remove, so
/// the renderer can retry `delete_device_keys` instead of losing the id.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDeviceKeysError {
    message: String,
    key_id: Option<String>,
}

#[cfg(target_os = "macos")]
fn with_store<T, E: From<String>>(
    run: impl FnOnce(&dyn keys::SecretStore) -> Result<T, E>,
) -> Result<T, E> {
    run(&keys::Keychain)
}

#[cfg(not(target_os = "macos"))]
fn with_store<T, E: From<String>>(
    _run: impl FnOnce(&dyn keys::SecretStore) -> Result<T, E>,
) -> Result<T, E> {
    Err(E::from(
        "Desktop device keys require macOS Keychain.".to_string(),
    ))
}

fn fill_random(buffer: &mut [u8]) -> Result<(), String> {
    getrandom::fill(buffer).map_err(|_| "Secure randomness is unavailable.".to_string())
}

#[tauri::command]
pub fn create_device_keys() -> Result<NativeDeviceKeys, CreateDeviceKeysError> {
    with_store(|store| keys::create(store, &mut fill_random))
        .map(|created| NativeDeviceKeys {
            key_id: created.key_id,
            signing_public_key: created.signing_public_key,
            unlock_public_key: created.unlock_public_key,
        })
        .map_err(|error| CreateDeviceKeysError {
            message: error.message,
            key_id: error.key_id,
        })
}

#[tauri::command]
pub fn sign_with_device_key(key_id: String, message: Vec<u8>) -> Result<Vec<u8>, String> {
    with_store(|store| keys::sign(store, &key_id, &message))
}

#[tauri::command]
pub fn derive_with_device_key(key_id: String, peer: Vec<u8>) -> Result<Vec<u8>, String> {
    with_store(|store| keys::derive(store, &key_id, &peer))
}

#[tauri::command]
pub fn delete_device_keys(key_id: String) -> Result<(), String> {
    with_store(|store| keys::delete(store, &key_id))
}

/// Gives the device key `key_id` its post-quantum keys, keeping any it
/// already has, and returns their public keys.
#[tauri::command]
pub fn create_device_pq_keys(key_id: String) -> Result<NativeDevicePqKeys, String> {
    with_store(|store| keys::create_pq(store, &key_id, &mut fill_random)).map(Into::into)
}

/// The post-quantum public keys of `key_id`, or `null` when it has none yet.
#[tauri::command]
pub fn device_pq_public_keys(key_id: String) -> Result<Option<NativeDevicePqKeys>, String> {
    with_store(|store| keys::pq_publics(store, &key_id)).map(|publics| publics.map(Into::into))
}

/// ML-KEM-768 decapsulation of a 1088-byte ciphertext: the 32-byte secret,
/// as raw bytes (an `ArrayBuffer` in the WebView, not a JSON array of
/// numbers). The crate returns it in a zeroizing buffer, which is wiped
/// here; the copy handed to the IPC response is sent and freed by Tauri
/// without being wiped, as every result the renderer receives is.
#[tauri::command]
pub fn decapsulate_with_device_key(
    key_id: String,
    ciphertext: Vec<u8>,
) -> Result<tauri::ipc::Response, String> {
    with_store(|store| keys::decapsulate(store, &key_id, &ciphertext))
        .map(|secret| tauri::ipc::Response::new(secret.to_vec()))
}

/// A hedged ML-DSA-65 signature under a FIPS 204 context of at most 255 bytes.
#[tauri::command]
pub fn sign_pq_with_device_key(
    key_id: String,
    message: Vec<u8>,
    context: Vec<u8>,
) -> Result<Vec<u8>, String> {
    with_store(|store| keys::sign_pq(store, &key_id, &message, &context, &mut fill_random))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The bridge (`desktopBridge.ts`) reads these exact field names.
    #[test]
    fn serializes_post_quantum_keys_for_the_bridge() {
        let native = NativeDevicePqKeys::from(keys::DevicePqPublics {
            ml_kem_public_key: vec![1, 2],
            ml_dsa_public_key: vec![3],
        });
        assert_eq!(
            serde_json::to_value(native).unwrap(),
            serde_json::json!({ "mlKemPublicKey": [1, 2], "mlDsaPublicKey": [3] })
        );
    }

    /// Off macOS there is no Keychain, so every command refuses before it
    /// reaches a store; the crate tests cover validation with a store.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn refuses_without_the_keychain() {
        let key_id = format!("dk_{}", "a".repeat(32));
        let refused = Err("Desktop device keys require macOS Keychain.".to_string());
        assert_eq!(create_device_pq_keys(key_id.clone()).map(|_| ()), refused);
        assert_eq!(device_pq_public_keys(key_id.clone()).map(|_| ()), refused);
        assert_eq!(
            decapsulate_with_device_key(key_id.clone(), vec![0; 1088]).map(|_| ()),
            refused
        );
        assert_eq!(
            sign_pq_with_device_key(key_id, b"m".to_vec(), Vec::new()).map(|_| ()),
            refused
        );
    }
}
