//! Device keys for the OpenZCAD desktop app (ADR-024, "Unlock and devices").
//!
//! Each desktop device has an ECDSA P-256 signing key and an ECDH P-256 unlock
//! key. They are created here, kept in a [`SecretStore`] (the macOS Keychain in
//! the app, next to the refresh credential), and used only through [`sign`]
//! and [`derive`]: the renderer receives public keys, signatures and ECDH
//! secrets, never the private key bytes. Browsers keep non-extractable
//! WebCrypto keys instead; `@openzcad/crypto` accepts either form.
//!
//! The wire formats match WebCrypto exactly, so the web code verifies and
//! derives the same way for both: public keys are 65-byte uncompressed SEC1
//! points, signatures are the 64-byte IEEE P1363 `r || s` over SHA-256 of the
//! message, and an ECDH secret is the 32-byte x-coordinate.
//!
//! Post-quantum halves (ADR-024, "Amendment 2026-12-02: post-quantum
//! migration", stage (b)): a device key id can also hold an ML-KEM-768 unlock
//! key (FIPS 203) and an ML-DSA-65 signing key (FIPS 204), stored as their
//! seeds (the 64-byte `d || z` and the 32-byte `xi`) in the same store and
//! used only through [`decapsulate`] and [`sign_pq`]. They are created by an
//! explicit [`create_pq`] call, never as a side effect, so key ids created
//! before them keep working unchanged and gain them when a caller asks. Their
//! formats are the FIPS ones `@noble/post-quantum` uses: a 1184-byte
//! encapsulation key, a 1088-byte ciphertext and 32-byte shared secret, a
//! 1952-byte ML-DSA public key and a 3309-byte signature.

use ml_dsa::{ExpandedSigningKey, MlDsa65};
use ml_kem::ml_kem_768::Ciphertext as MlKemCiphertext;
use ml_kem::{Decapsulate, DecapsulationKey768, KeyExport, KeyInit};
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::sec1::ToSec1Point;
use p256::{PublicKey, SecretKey};
use zeroize::Zeroizing;

/// Bytes of an uncompressed P-256 public key.
pub const PUBLIC_KEY_BYTES: usize = 65;
const SECRET_KEY_BYTES: usize = 32;
const KEY_ID_PREFIX: &str = "dk_";
const KEY_ID_HEX_BYTES: usize = 16;
/// Messages the renderer asks to sign are statements and envelope digests,
/// a few kilobytes at most; refuse anything absurd before hashing it.
const MAX_MESSAGE_BYTES: usize = 1 << 20;
/// Bytes of an ML-KEM-768 encapsulation (public) key.
pub const ML_KEM_PUBLIC_KEY_BYTES: usize = 1184;
/// Bytes of an ML-KEM-768 ciphertext.
pub const ML_KEM_CIPHERTEXT_BYTES: usize = 1088;
/// Bytes of an ML-KEM shared secret.
pub const ML_KEM_SHARED_SECRET_BYTES: usize = 32;
/// Bytes of an ML-DSA-65 public key.
pub const ML_DSA_PUBLIC_KEY_BYTES: usize = 1952;
/// Bytes of an ML-DSA-65 signature.
pub const ML_DSA_SIGNATURE_BYTES: usize = 3309;
/// The longest FIPS 204 context string.
pub const ML_DSA_MAX_CONTEXT_BYTES: usize = 255;
/// FIPS 203 `d || z`.
const ML_KEM_SEED_BYTES: usize = 64;
/// FIPS 204 `xi`.
const ML_DSA_SEED_BYTES: usize = 32;

/// Where the private halves live. Implementations must keep them on this
/// device only; the app uses the macOS Keychain.
pub trait SecretStore {
    fn put(&self, account: &str, secret: &[u8]) -> Result<(), String>;
    /// Stores `secret` only if `account` holds nothing yet, atomically:
    /// `Ok(true)` when it was added, `Ok(false)` when an entry already
    /// existed, which is left unchanged. Post-quantum seeds are written only
    /// this way, so a seed whose public key was returned is never replaced.
    fn add(&self, account: &str, secret: &[u8]) -> Result<bool, String>;
    fn get(&self, account: &str) -> Result<Option<Vec<u8>>, String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// What the renderer learns about a newly created device key pair.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceKeyPublics {
    pub key_id: String,
    pub signing_public_key: Vec<u8>,
    pub unlock_public_key: Vec<u8>,
}

/// The post-quantum public keys of a device key id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevicePqPublics {
    /// The 1184-byte ML-KEM-768 encapsulation key.
    pub ml_kem_public_key: Vec<u8>,
    /// The 1952-byte ML-DSA-65 public key.
    pub ml_dsa_public_key: Vec<u8>,
}

/// Why [`create`] failed, and what it may have left behind.
///
/// `key_id` is set only when a key was stored and removing it failed too:
/// the store may still hold keys under that id, and it is their only name.
/// The caller passes it to [`delete`] later instead of losing it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateError {
    pub message: String,
    pub key_id: Option<String>,
}

impl From<String> for CreateError {
    fn from(message: String) -> Self {
        CreateError {
            message,
            key_id: None,
        }
    }
}

/// Fills a buffer with cryptographically secure random bytes.
pub type FillRandom<'a> = &'a mut dyn FnMut(&mut [u8]) -> Result<(), String>;

fn signing_account(key_id: &str) -> String {
    format!("{key_id}.signing")
}

fn unlock_account(key_id: &str) -> String {
    format!("{key_id}.unlock")
}

fn ml_kem_account(key_id: &str) -> String {
    format!("{key_id}.ml-kem")
}

fn ml_dsa_account(key_id: &str) -> String {
    format!("{key_id}.ml-dsa")
}

/// A key id is `dk_` and 32 lowercase hex digits: it names Keychain entries,
/// so nothing else may reach the store from the renderer.
pub fn is_key_id(value: &str) -> bool {
    value.strip_prefix(KEY_ID_PREFIX).is_some_and(|hex| {
        hex.len() == KEY_ID_HEX_BYTES * 2
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

fn checked_key_id(key_id: &str) -> Result<&str, String> {
    if is_key_id(key_id) {
        Ok(key_id)
    } else {
        Err("Invalid device key id.".to_string())
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A uniformly random valid scalar: candidates outside `[1, n)` are redrawn,
/// which happens with probability about 2^-32.
fn random_secret(fill_random: FillRandom<'_>) -> Result<SecretKey, String> {
    for _ in 0..64 {
        let mut bytes = [0u8; SECRET_KEY_BYTES];
        fill_random(&mut bytes)?;
        let candidate = SecretKey::from_slice(&bytes);
        bytes.fill(0);
        if let Ok(secret) = candidate {
            return Ok(secret);
        }
    }
    Err("Could not generate a device key.".to_string())
}

fn public_bytes(secret: &SecretKey) -> Vec<u8> {
    secret.public_key().to_sec1_point(false).as_bytes().to_vec()
}

fn load_secret(store: &dyn SecretStore, account: &str) -> Result<SecretKey, String> {
    let mut bytes = store
        .get(account)?
        .ok_or_else(|| "This device's key is not in the Keychain.".to_string())?;
    let secret = SecretKey::from_slice(&bytes);
    bytes.fill(0);
    secret.map_err(|_| "This device's stored key is damaged.".to_string())
}

/// Creates a signing and an unlock key, stores both, and returns their
/// public halves under a fresh key id. If the second write fails the first is
/// removed, so a failed creation leaves nothing behind; if that removal fails
/// as well, the error carries the key id so the caller can retry [`delete`].
pub fn create(
    store: &dyn SecretStore,
    fill_random: FillRandom<'_>,
) -> Result<DeviceKeyPublics, CreateError> {
    let mut id = [0u8; KEY_ID_HEX_BYTES];
    fill_random(&mut id)?;
    let key_id = format!("{KEY_ID_PREFIX}{}", hex(&id));
    let signing = random_secret(fill_random)?;
    let unlock = random_secret(fill_random)?;
    let mut signing_bytes = signing.to_bytes();
    let stored = store.put(&signing_account(&key_id), &signing_bytes);
    signing_bytes.fill(0);
    stored?;
    let mut unlock_bytes = unlock.to_bytes();
    let stored = store.put(&unlock_account(&key_id), &unlock_bytes);
    unlock_bytes.fill(0);
    if let Err(message) = stored {
        let key_id = store
            .delete(&signing_account(&key_id))
            .err()
            .map(|_| key_id);
        return Err(CreateError { message, key_id });
    }
    Ok(DeviceKeyPublics {
        signing_public_key: public_bytes(&signing),
        unlock_public_key: public_bytes(&unlock),
        key_id,
    })
}

/// Signs `message` with the device signing key: ECDSA P-256 over SHA-256,
/// returned as the 64-byte `r || s` WebCrypto produces and verifies.
pub fn sign(store: &dyn SecretStore, key_id: &str, message: &[u8]) -> Result<Vec<u8>, String> {
    let key_id = checked_key_id(key_id)?;
    if message.len() > MAX_MESSAGE_BYTES {
        return Err("The message to sign is too large.".to_string());
    }
    let secret = load_secret(store, &signing_account(key_id))?;
    let signature: Signature = SigningKey::from(&secret).sign(message);
    Ok(signature.to_bytes().to_vec())
}

/// The 32-byte ECDH secret between the device unlock key and `peer`, a
/// 65-byte uncompressed P-256 public key, as WebCrypto's `deriveBits` returns.
pub fn derive(store: &dyn SecretStore, key_id: &str, peer: &[u8]) -> Result<Vec<u8>, String> {
    let key_id = checked_key_id(key_id)?;
    if peer.len() != PUBLIC_KEY_BYTES || peer[0] != 0x04 {
        return Err("Expected an uncompressed P-256 public key.".to_string());
    }
    let peer = PublicKey::from_sec1_bytes(peer)
        .map_err(|_| "The peer public key is not on P-256.".to_string())?;
    let secret = load_secret(store, &unlock_account(key_id))?;
    let shared = p256::ecdh::diffie_hellman(secret.to_nonzero_scalar(), peer.as_affine());
    Ok(shared.raw_secret_bytes().to_vec())
}

/// Removes every key under `key_id`: both P-256 keys and the post-quantum
/// seeds, if any. Each removal is attempted even when an earlier one fails,
/// and the first failure is returned. Deleting keys that are already gone
/// succeeds.
pub fn delete(store: &dyn SecretStore, key_id: &str) -> Result<(), String> {
    let key_id = checked_key_id(key_id)?;
    let accounts: [fn(&str) -> String; 4] = [
        signing_account,
        unlock_account,
        ml_kem_account,
        ml_dsa_account,
    ];
    accounts
        .map(|account| store.delete(&account(key_id)))
        .into_iter()
        .fold(Ok(()), Result::and)
}

fn damaged() -> String {
    "This device's stored key is damaged.".to_string()
}

/// A stored seed of exactly `len` bytes, or `None` when there is none.
fn stored_seed(
    store: &dyn SecretStore,
    account: &str,
    len: usize,
) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
    match store.get(account)?.map(Zeroizing::new) {
        Some(seed) if seed.len() != len => Err(damaged()),
        seed => Ok(seed),
    }
}

fn load_pq_seed(
    store: &dyn SecretStore,
    account: &str,
    len: usize,
) -> Result<Zeroizing<Vec<u8>>, String> {
    stored_seed(store, account, len)?
        .ok_or_else(|| "This device's post-quantum key is not in the Keychain.".to_string())
}

// Zeroization. Every buffer this crate owns that holds a seed, a secret
// key or a shared secret is a `Zeroizing` value, and seeds reach the crates
// as references into those buffers. The expanded keys zeroize themselves on drop
// (the crates' `zeroize` feature). The pinned crates do not wipe their own
// stack intermediates, a limitation this crate cannot fix:
// - ml-kem 0.3.4: `KeyInit::new` copies the seed into `from_seed` by
//   value; key generation leaves `sigma`, `s` and `e`, and decapsulation
//   leaves `m'`, `(K', r')`, the implicit-rejection `K-bar` and the
//   re-encryption's noise.
// - ml-dsa 0.1.2: key generation leaves `rho'` and `t` (whose low bits are
//   the secret `t0`); signing leaves `rho''`, the mask `y`, `w`, and
//   `cs1`/`cs2`. Its SHAKE states do zeroize on drop.

/// ML-KEM-768.KeyGen_internal(d, z) from the 64-byte seed `d || z`,
/// borrowed from the caller's buffer without a copy. The key zeroizes itself
/// on drop.
fn ml_kem_key(seed: &[u8]) -> Result<DecapsulationKey768, String> {
    let seed = <&ml_kem::Seed>::try_from(seed).map_err(|_| damaged())?;
    Ok(DecapsulationKey768::new(seed))
}

/// ML-DSA-65.KeyGen_internal(xi), expanded for signing, from a borrowed
/// seed. The key zeroizes itself on drop.
fn ml_dsa_key(seed: &[u8]) -> Result<ExpandedSigningKey<MlDsa65>, String> {
    let seed = <&ml_dsa::Seed>::try_from(seed).map_err(|_| damaged())?;
    Ok(ExpandedSigningKey::from_seed(seed))
}

fn ml_kem_public(key: &DecapsulationKey768) -> Vec<u8> {
    key.encapsulation_key().to_bytes().to_vec()
}

fn ml_dsa_public(key: &ExpandedSigningKey<MlDsa65>) -> Vec<u8> {
    key.verifying_key().encode().to_vec()
}

fn pq_publics_from(ml_kem_seed: &[u8], ml_dsa_seed: &[u8]) -> Result<DevicePqPublics, String> {
    Ok(DevicePqPublics {
        ml_kem_public_key: ml_kem_public(&ml_kem_key(ml_kem_seed)?),
        ml_dsa_public_key: ml_dsa_public(&ml_dsa_key(ml_dsa_seed)?),
    })
}

/// The seed stored under `account`, or a fresh one added there now. The
/// write is add-only: when another caller (another process sharing the
/// Keychain) added a seed first, that seed wins and is returned, because
/// its public key may already have been handed out.
fn existing_or_new_seed(
    store: &dyn SecretStore,
    account: &str,
    len: usize,
    fill_random: FillRandom<'_>,
) -> Result<Zeroizing<Vec<u8>>, String> {
    if let Some(seed) = stored_seed(store, account, len)? {
        return Ok(seed);
    }
    let mut seed = Zeroizing::new(vec![0u8; len]);
    fill_random(&mut seed)?;
    if store.add(account, &seed)? {
        return Ok(seed);
    }
    stored_seed(store, account, len)?.ok_or_else(|| {
        "This device's post-quantum key was removed while it was being created.".to_string()
    })
}

/// Gives the device key `key_id` its ML-KEM-768 unlock key and ML-DSA-65
/// signing key and returns their public keys.
///
/// - Only an existing device key gains them: without its P-256 signing key
///   the id is refused, so nothing is stored under an id no record names.
/// - Seeds are written add-only ([`SecretStore::add`]). A half that already
///   exists, including one another process added a moment ago, is kept and
///   its public key re-derived, never replaced: that public key may already
///   be announced. Calling this again returns the same keys.
/// - A failed write leaves any seed this call added in place. Its public key
///   was never returned, a later call reuses it, and [`delete`] removes it.
///   Removing it here could race a concurrent call that already returned it.
/// - A [`delete`] that overlaps this call removes the signing key first and
///   the seeds last. The signing key is therefore read again after the
///   seeds are written: if it is gone, the delete ran past this call's
///   check, so the seeds it may have missed are removed and the call fails.
///   A delete that starts after that read removes the seeds itself.
pub fn create_pq(
    store: &dyn SecretStore,
    key_id: &str,
    fill_random: FillRandom<'_>,
) -> Result<DevicePqPublics, String> {
    let key_id = checked_key_id(key_id)?;
    load_secret(store, &signing_account(key_id))?;
    let seeds = existing_or_new_seed(
        store,
        &ml_kem_account(key_id),
        ML_KEM_SEED_BYTES,
        &mut *fill_random,
    )
    .and_then(|ml_kem_seed| {
        existing_or_new_seed(
            store,
            &ml_dsa_account(key_id),
            ML_DSA_SEED_BYTES,
            &mut *fill_random,
        )
        .map(|ml_dsa_seed| (ml_kem_seed, ml_dsa_seed))
    });
    // Read again even when a write failed: a delete that ran past the check
    // above must not be left with the seed this call added before failing.
    if store
        .get(&signing_account(key_id))?
        .map(Zeroizing::new)
        .is_none()
    {
        let ml_kem = store.delete(&ml_kem_account(key_id));
        let ml_dsa = store.delete(&ml_dsa_account(key_id));
        ml_kem.and(ml_dsa)?;
        return Err("This device's key is not in the Keychain.".to_string());
    }
    let (ml_kem_seed, ml_dsa_seed) = seeds?;
    pq_publics_from(&ml_kem_seed, &ml_dsa_seed)
}

/// The post-quantum public keys of `key_id`, re-derived from the stored
/// seeds, or `None` when it has no complete pair: a key created before
/// post-quantum keys existed, or one whose [`create_pq`] did not finish.
pub fn pq_publics(
    store: &dyn SecretStore,
    key_id: &str,
) -> Result<Option<DevicePqPublics>, String> {
    let key_id = checked_key_id(key_id)?;
    let Some(ml_kem_seed) = stored_seed(store, &ml_kem_account(key_id), ML_KEM_SEED_BYTES)? else {
        return Ok(None);
    };
    let Some(ml_dsa_seed) = stored_seed(store, &ml_dsa_account(key_id), ML_DSA_SEED_BYTES)? else {
        return Ok(None);
    };
    pq_publics_from(&ml_kem_seed, &ml_dsa_seed).map(Some)
}

/// ML-KEM-768.Decaps with the device unlock key: the 32-byte shared secret
/// for a 1088-byte `ciphertext`. A ciphertext that was not made for this
/// key yields FIPS 203's implicit-rejection secret, not an error.
pub fn decapsulate(
    store: &dyn SecretStore,
    key_id: &str,
    ciphertext: &[u8],
) -> Result<Zeroizing<Vec<u8>>, String> {
    let key_id = checked_key_id(key_id)?;
    let ciphertext = MlKemCiphertext::try_from(ciphertext)
        .map_err(|_| "Expected a 1088-byte ML-KEM-768 ciphertext.".to_string())?;
    let seed = load_pq_seed(store, &ml_kem_account(key_id), ML_KEM_SEED_BYTES)?;
    Ok(decapsulate_with(&ml_kem_key(&seed)?, &ciphertext))
}

fn decapsulate_with(key: &DecapsulationKey768, ciphertext: &MlKemCiphertext) -> Zeroizing<Vec<u8>> {
    let secret = Zeroizing::new(key.decapsulate(ciphertext));
    Zeroizing::new(secret.to_vec())
}

/// ML-DSA-65 signature over `message` under the FIPS 204 `context` string
/// (at most 255 bytes), with the device ML-DSA key. Signing is hedged, the
/// FIPS 204 default: each signature draws a fresh 32-byte `rnd`.
pub fn sign_pq(
    store: &dyn SecretStore,
    key_id: &str,
    message: &[u8],
    context: &[u8],
    fill_random: FillRandom<'_>,
) -> Result<Vec<u8>, String> {
    let key_id = checked_key_id(key_id)?;
    if message.len() > MAX_MESSAGE_BYTES {
        return Err("The message to sign is too large.".to_string());
    }
    if context.len() > ML_DSA_MAX_CONTEXT_BYTES {
        return Err("The signing context is longer than 255 bytes.".to_string());
    }
    let seed = load_pq_seed(store, &ml_dsa_account(key_id), ML_DSA_SEED_BYTES)?;
    let key = ml_dsa_key(&seed)?;
    let mut rnd = Zeroizing::new(ml_dsa::B32::default());
    fill_random(&mut rnd)?;
    ml_dsa_sign_with(&key, message, context, &rnd)
}

/// FIPS 204 Algorithm 2, ML-DSA.Sign (pure), with the caller's `rnd`:
/// `M' = 0 || |ctx| || ctx || M` goes to ML-DSA.Sign_internal. An all-zero
/// `rnd` is the deterministic variant. The crate's own `sign_randomized`
/// takes a `rand_core` generator instead of [`FillRandom`]; this is the same
/// algorithm, and the ACVP sigGen vectors (external interface, with
/// context) pin it byte for byte. Sign_internal's rejection loop runs about
/// five rounds on average for ML-DSA-65 and may run 13107 before the crate
/// panics, a bound no key reaches in practice.
fn ml_dsa_sign_with(
    key: &ExpandedSigningKey<MlDsa65>,
    message: &[u8],
    context: &[u8],
    rnd: &ml_dsa::B32,
) -> Result<Vec<u8>, String> {
    let context_len = u8::try_from(context.len())
        .map_err(|_| "The signing context is longer than 255 bytes.".to_string())?;
    let signature = key.sign_internal(&[&[0, context_len], context, message], rnd);
    Ok(signature.encode().to_vec())
}

/// The macOS Keychain, as generic passwords under the app's own service and
/// beside its refresh credential. Entries do not sync off this Mac.
#[cfg(target_os = "macos")]
pub struct Keychain;

#[cfg(target_os = "macos")]
const KEYCHAIN_SERVICE: &str = "app.esau.openzcad.device-keys";

#[cfg(target_os = "macos")]
const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;

#[cfg(target_os = "macos")]
const ERR_SEC_DUPLICATE_ITEM: i32 = -25299;

#[cfg(target_os = "macos")]
impl SecretStore for Keychain {
    fn put(&self, account: &str, secret: &[u8]) -> Result<(), String> {
        use security_framework::passwords::{set_generic_password_options, PasswordOptions};
        let mut options = PasswordOptions::new_generic_password(KEYCHAIN_SERVICE, account);
        options.set_access_synchronized(Some(false));
        set_generic_password_options(secret, options)
            .map_err(|_| "OpenZCAD could not save its device key to the Keychain.".to_string())
    }

    /// `SecItemAdd` alone, which fails with `errSecDuplicateItem` instead of
    /// updating like [`put`](Self::put). It names the same item `put` writes
    /// (generic password, service, account), and an added item is not
    /// synchronizable, `SecItemAdd`'s default and what `put` sets. The
    /// `CFData` copy of the secret is released by Core Foundation without
    /// being wiped, as `put`'s is.
    fn add(&self, account: &str, secret: &[u8]) -> Result<bool, String> {
        use core_foundation::data::CFData;
        use security_framework::item::{ItemAddOptions, ItemAddValue, ItemClass};
        let mut options = ItemAddOptions::new(ItemAddValue::Data {
            class: ItemClass::generic_password(),
            data: CFData::from_buffer(secret),
        });
        options
            .set_service(KEYCHAIN_SERVICE)
            .set_account_name(account);
        match options.add() {
            Ok(()) => Ok(true),
            Err(error) if error.code() == ERR_SEC_DUPLICATE_ITEM => Ok(false),
            Err(_) => Err("OpenZCAD could not save its device key to the Keychain.".to_string()),
        }
    }

    fn get(&self, account: &str) -> Result<Option<Vec<u8>>, String> {
        use security_framework::passwords::get_generic_password;
        match get_generic_password(KEYCHAIN_SERVICE, account) {
            Ok(secret) => Ok(Some(secret)),
            Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(None),
            Err(_) => Err("OpenZCAD could not read its device key from the Keychain.".to_string()),
        }
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        use security_framework::passwords::delete_generic_password;
        match delete_generic_password(KEYCHAIN_SERVICE, account) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(()),
            Err(_) => {
                Err("OpenZCAD could not remove its device key from the Keychain.".to_string())
            }
        }
    }
}

#[cfg(test)]
mod acvp_vectors;

#[cfg(test)]
mod tests {
    mod seal2_vectors;

    use super::*;
    use p256::ecdsa::signature::Verifier;
    use p256::ecdsa::VerifyingKey;
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;

    /// Runs just before the next `add` to its account, standing in for
    /// another process that reaches the Keychain at that moment.
    type Interleaved = Box<dyn FnOnce(&MemoryStore)>;

    #[derive(Default)]
    struct MemoryStore {
        secrets: RefCell<HashMap<String, Vec<u8>>>,
        fail_account: Option<String>,
        /// Deletions fail while set, as a locked Keychain's would.
        fail_delete: Cell<bool>,
        before_add: RefCell<Option<(String, Interleaved)>>,
    }

    impl SecretStore for MemoryStore {
        fn put(&self, account: &str, secret: &[u8]) -> Result<(), String> {
            if self.fail_account.as_deref() == Some(account) {
                return Err("store failed".to_string());
            }
            self.secrets
                .borrow_mut()
                .insert(account.to_string(), secret.to_vec());
            Ok(())
        }
        fn add(&self, account: &str, secret: &[u8]) -> Result<bool, String> {
            let interleaved = self.before_add.borrow_mut().take();
            match interleaved {
                Some((target, run)) if target == account => run(self),
                other => *self.before_add.borrow_mut() = other,
            }
            if self.fail_account.as_deref() == Some(account) {
                return Err("store failed".to_string());
            }
            let mut secrets = self.secrets.borrow_mut();
            if secrets.contains_key(account) {
                return Ok(false);
            }
            secrets.insert(account.to_string(), secret.to_vec());
            Ok(true)
        }
        fn get(&self, account: &str) -> Result<Option<Vec<u8>>, String> {
            Ok(self.secrets.borrow().get(account).cloned())
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            if self.fail_delete.get() {
                return Err("delete failed".to_string());
            }
            self.secrets.borrow_mut().remove(account);
            Ok(())
        }
    }

    /// Deterministic bytes for tests only; the app passes `getrandom`.
    fn counter_random() -> impl FnMut(&mut [u8]) -> Result<(), String> {
        // xorshift64: deterministic and non-repeating over these few bytes.
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        move |buffer: &mut [u8]| {
            for byte in buffer.iter_mut() {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                *byte = state as u8;
            }
            Ok(())
        }
    }

    fn created(store: &MemoryStore) -> DeviceKeyPublics {
        create(store, &mut counter_random()).expect("create")
    }

    #[test]
    fn creates_keys_whose_private_halves_stay_in_the_store() {
        let store = MemoryStore::default();
        let keys = created(&store);
        assert!(is_key_id(&keys.key_id));
        assert_eq!(keys.signing_public_key.len(), PUBLIC_KEY_BYTES);
        assert_eq!(keys.unlock_public_key.len(), PUBLIC_KEY_BYTES);
        assert_ne!(keys.signing_public_key, keys.unlock_public_key);
        let secrets = store.secrets.borrow();
        assert_eq!(secrets.len(), 2);
        for secret in secrets.values() {
            assert_eq!(secret.len(), SECRET_KEY_BYTES);
        }
    }

    #[test]
    fn signs_p1363_signatures_the_public_key_verifies() {
        let store = MemoryStore::default();
        let keys = created(&store);
        let message = b"v1 device approval grant signature";
        let signature = sign(&store, &keys.key_id, message).expect("sign");
        assert_eq!(signature.len(), 64);
        let verifying = VerifyingKey::from_sec1_bytes(&keys.signing_public_key).unwrap();
        let parsed = Signature::from_slice(&signature).unwrap();
        assert!(verifying.verify(message, &parsed).is_ok());
        assert!(verifying.verify(b"another message", &parsed).is_err());
    }

    #[test]
    fn derives_the_same_secret_from_both_sides() {
        let store = MemoryStore::default();
        let keys = created(&store);
        let peer = random_secret(&mut counter_random()).unwrap();
        let peer_public = public_bytes(&peer);
        let ours = derive(&store, &keys.key_id, &peer_public).expect("derive");
        let device_public = PublicKey::from_sec1_bytes(&keys.unlock_public_key).unwrap();
        let theirs =
            p256::ecdh::diffie_hellman(peer.to_nonzero_scalar(), device_public.as_affine());
        assert_eq!(ours.len(), 32);
        assert_eq!(ours[..], theirs.raw_secret_bytes()[..]);
    }

    #[test]
    fn refuses_bad_ids_peers_and_missing_keys() {
        let store = MemoryStore::default();
        let keys = created(&store);
        for id in [
            "",
            "dk_",
            "dk_XYZ",
            "../dk_00",
            "dk_0123456789abcdef0123456789ABCDEF",
        ] {
            assert!(sign(&store, id, b"m").is_err(), "{id}");
            assert!(derive(&store, id, &keys.unlock_public_key).is_err(), "{id}");
            assert!(delete(&store, id).is_err(), "{id}");
        }
        let mut compressed = keys.unlock_public_key.clone();
        compressed[0] = 0x02;
        assert!(derive(&store, &keys.key_id, &compressed[..33]).is_err());
        let mut off_curve = keys.unlock_public_key.clone();
        off_curve[64] ^= 1;
        assert!(derive(&store, &keys.key_id, &off_curve).is_err());
        assert!(sign(&store, &keys.key_id, &vec![0u8; MAX_MESSAGE_BYTES + 1]).is_err());
        delete(&store, &keys.key_id).expect("delete");
        assert!(store.secrets.borrow().is_empty());
        assert!(sign(&store, &keys.key_id, b"m").is_err());
        assert!(derive(&store, &keys.key_id, &keys.unlock_public_key).is_err());
        delete(&store, &keys.key_id).expect("delete twice");
    }

    #[test]
    fn a_failed_creation_leaves_nothing_behind() {
        let mut random = counter_random();
        let mut probe = [0u8; KEY_ID_HEX_BYTES];
        random(&mut probe).unwrap();
        let key_id = format!("{KEY_ID_PREFIX}{}", hex(&probe));
        let store = MemoryStore {
            fail_account: Some(unlock_account(&key_id)),
            ..MemoryStore::default()
        };
        assert_eq!(
            create(&store, &mut counter_random()),
            Err(CreateError {
                message: "store failed".to_string(),
                key_id: None
            })
        );
        assert!(store.secrets.borrow().is_empty());
    }

    #[test]
    fn a_failed_cleanup_returns_the_key_id_for_a_retry() {
        let mut random = counter_random();
        let mut probe = [0u8; KEY_ID_HEX_BYTES];
        random(&mut probe).unwrap();
        let key_id = format!("{KEY_ID_PREFIX}{}", hex(&probe));
        let store = MemoryStore {
            fail_account: Some(unlock_account(&key_id)),
            fail_delete: Cell::new(true),
            ..MemoryStore::default()
        };
        // The signing key was stored, the unlock key was not, and removing
        // the signing key failed: the error keeps the only name for it.
        let error = create(&store, &mut counter_random()).unwrap_err();
        assert_eq!(error.message, "store failed");
        assert_eq!(error.key_id.as_deref(), Some(key_id.as_str()));
        assert!(store
            .secrets
            .borrow()
            .contains_key(&signing_account(&key_id)));
        // Once the store works again, deleting by that id removes it.
        store.fail_delete.set(false);
        delete(&store, error.key_id.as_deref().unwrap()).expect("retry delete");
        assert!(store.secrets.borrow().is_empty());
    }

    #[test]
    fn a_failed_first_write_names_no_key() {
        let mut random = counter_random();
        let mut probe = [0u8; KEY_ID_HEX_BYTES];
        random(&mut probe).unwrap();
        let key_id = format!("{KEY_ID_PREFIX}{}", hex(&probe));
        let store = MemoryStore {
            fail_account: Some(signing_account(&key_id)),
            fail_delete: Cell::new(true),
            ..MemoryStore::default()
        };
        // Nothing was stored, so there is nothing to retry.
        let error = create(&store, &mut counter_random()).unwrap_err();
        assert_eq!(error.key_id, None);
        assert!(store.secrets.borrow().is_empty());
    }

    /// Computed with WebCrypto in Node: the formats here must be exactly the
    /// ones the web code imports, verifies and derives with.
    #[test]
    fn matches_webcrypto() {
        fn bytes(hex: &str) -> Vec<u8> {
            (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
                .collect()
        }
        let signing = SecretKey::from_slice(&[0x11; 32]).unwrap();
        let unlock = SecretKey::from_slice(&[0x22; 32]).unwrap();
        assert_eq!(
            public_bytes(&signing),
            bytes("040217e617f0b6443928278f96999e69a23a4f2c152bdf6d6cdf66e5b80282d4ed194a7debcb97712d2dda3ca85aa8765a56f45fc758599652f2897c65306e5794")
        );
        assert_eq!(
            public_bytes(&unlock),
            bytes("04d65a93977caa3d1b081852ff57a79e465f1660577304baead505dd3a48589cf350185e895372df6221ea3a137557e473fddb6755f05bd507c3c533fce9c91285")
        );
        let key_id = format!("{KEY_ID_PREFIX}{}", "ab".repeat(KEY_ID_HEX_BYTES));
        let store = MemoryStore::default();
        store
            .put(&signing_account(&key_id), &signing.to_bytes())
            .unwrap();
        store
            .put(&unlock_account(&key_id), &unlock.to_bytes())
            .unwrap();
        let peer = bytes("0451a7580833898ea1b183cbd7350a4099078c6ef1c1e18e970cd7683035f25e7d0110522712b0b5a7cff081685486984a94e6831edac46e7360fa9d834a7a81a1");
        assert_eq!(
            derive(&store, &key_id, &peer).unwrap(),
            bytes("5f1c591a4bba11bee0d5a2a642eef6385d59aab8d6a6f151d8d857e2e822a67f")
        );
        let message = b"openzcad keychain vector";
        let webcrypto = Signature::from_slice(&bytes("017c37f8f73e22540ac3a2c5b9bf9016679720328b1e16816e980121594ba5e57329e0aed2b083af35a593dcc171657772f99689a87e21d16160789c8b6cdd82")).unwrap();
        let verifying = *SigningKey::from(&signing).verifying_key();
        assert!(verifying.verify(message, &webcrypto).is_ok());
        let ours = Signature::from_slice(&sign(&store, &key_id, message).unwrap()).unwrap();
        assert!(verifying.verify(message, &ours).is_ok());
    }

    #[test]
    fn random_failures_surface() {
        let store = MemoryStore::default();
        let mut failing = |_: &mut [u8]| Err::<(), String>("no entropy".to_string());
        assert_eq!(
            create(&store, &mut failing),
            Err(CreateError::from("no entropy".to_string()))
        );
        assert!(store.secrets.borrow().is_empty());
    }

    fn unhex(hex: &str) -> Vec<u8> {
        assert_eq!(hex.len() % 2, 0, "odd hex length");
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        hex(&Sha256::digest(bytes))
    }

    /// Hands out exactly `bytes`, as a fixed `rnd` for a known answer.
    fn fixed_random(bytes: Vec<u8>) -> impl FnMut(&mut [u8]) -> Result<(), String> {
        move |buffer: &mut [u8]| {
            assert_eq!(buffer.len(), bytes.len(), "unexpected randomness request");
            buffer.copy_from_slice(&bytes);
            Ok(())
        }
    }

    fn sequence(start: u8, len: usize) -> Vec<u8> {
        (0..len).map(|i| start.wrapping_add(i as u8)).collect()
    }

    fn with_pq(store: &MemoryStore) -> (DeviceKeyPublics, DevicePqPublics) {
        let keys = created(store);
        let pq = create_pq(store, &keys.key_id, &mut counter_random()).expect("create_pq");
        (keys, pq)
    }

    fn verifies(public_key: &[u8], message: &[u8], context: &[u8], signature: &[u8]) -> bool {
        let encoded = ml_dsa::EncodedVerifyingKey::<MlDsa65>::try_from(public_key).unwrap();
        let verifying = ml_dsa::VerifyingKey::<MlDsa65>::decode(&encoded);
        ml_dsa::Signature::<MlDsa65>::try_from(signature)
            .is_ok_and(|signature| verifying.verify_with_context(message, context, &signature))
    }

    #[test]
    fn creates_post_quantum_keys_beside_the_p256_ones() {
        let store = MemoryStore::default();
        let (keys, pq) = with_pq(&store);
        assert_eq!(pq.ml_kem_public_key.len(), ML_KEM_PUBLIC_KEY_BYTES);
        assert_eq!(pq.ml_dsa_public_key.len(), ML_DSA_PUBLIC_KEY_BYTES);
        {
            let secrets = store.secrets.borrow();
            assert_eq!(secrets.len(), 4);
            assert_eq!(
                secrets[&ml_kem_account(&keys.key_id)].len(),
                ML_KEM_SEED_BYTES
            );
            assert_eq!(
                secrets[&ml_dsa_account(&keys.key_id)].len(),
                ML_DSA_SEED_BYTES
            );
        }
        // Asking again re-derives the same keys and never replaces a seed.
        let before = store.secrets.borrow().clone();
        assert_eq!(
            create_pq(&store, &keys.key_id, &mut counter_random()),
            Ok(pq.clone())
        );
        assert_eq!(*store.secrets.borrow(), before);
        assert_eq!(pq_publics(&store, &keys.key_id), Ok(Some(pq)));
    }

    #[test]
    fn decapsulates_what_the_encapsulation_key_encapsulated() {
        let store = MemoryStore::default();
        let (keys, pq) = with_pq(&store);
        let encapsulation_key = ml_kem::EncapsulationKey768::new(
            &ml_kem::Key::<ml_kem::EncapsulationKey768>::try_from(&pq.ml_kem_public_key[..])
                .unwrap(),
        )
        .unwrap();
        for m in [[0x31u8; 32], [0x7eu8; 32]] {
            let (ciphertext, secret) =
                encapsulation_key.encapsulate_deterministic(&ml_kem::B32::from(m));
            let ours = decapsulate(&store, &keys.key_id, &ciphertext).expect("decapsulate");
            assert_eq!(ours.len(), ML_KEM_SHARED_SECRET_BYTES);
            assert_eq!(ours[..], secret[..]);
            // A tampered ciphertext is implicitly rejected: another secret.
            let mut tampered = ciphertext.to_vec();
            tampered[0] ^= 1;
            let rejected = decapsulate(&store, &keys.key_id, &tampered).unwrap();
            assert_ne!(rejected[..], secret[..]);
        }
    }

    #[test]
    fn signs_hedged_ml_dsa_signatures_the_public_key_verifies() {
        let store = MemoryStore::default();
        let (keys, pq) = with_pq(&store);
        let message = b"v2 device approval grant hybrid signature";
        let context = b"OpenZCAD E2EE hybrid";
        let mut random = counter_random();
        let first = sign_pq(&store, &keys.key_id, message, context, &mut random).expect("sign");
        let second = sign_pq(&store, &keys.key_id, message, context, &mut random).expect("sign");
        assert_eq!(first.len(), ML_DSA_SIGNATURE_BYTES);
        // Hedged: fresh randomness gives a different, equally valid signature.
        assert_ne!(first, second);
        for signature in [&first, &second] {
            assert!(verifies(&pq.ml_dsa_public_key, message, context, signature));
        }
        assert!(!verifies(
            &pq.ml_dsa_public_key,
            b"another message",
            context,
            &first
        ));
        assert!(!verifies(
            &pq.ml_dsa_public_key,
            message,
            b"another context",
            &first
        ));
        assert!(!verifies(&pq.ml_dsa_public_key, message, b"", &first));
        let empty = sign_pq(&store, &keys.key_id, message, b"", &mut random).unwrap();
        assert!(verifies(&pq.ml_dsa_public_key, message, b"", &empty));
        let longest = vec![7u8; ML_DSA_MAX_CONTEXT_BYTES];
        let signed = sign_pq(&store, &keys.key_id, message, &longest, &mut random).unwrap();
        assert!(verifies(&pq.ml_dsa_public_key, message, &longest, &signed));
    }

    #[test]
    fn keys_created_before_post_quantum_keys_keep_working() {
        let store = MemoryStore::default();
        let keys = created(&store);
        let p256_secrets = store.secrets.borrow().clone();
        assert_eq!(pq_publics(&store, &keys.key_id), Ok(None));
        assert_eq!(
            decapsulate(&store, &keys.key_id, &[0u8; ML_KEM_CIPHERTEXT_BYTES]),
            Err("This device's post-quantum key is not in the Keychain.".to_string())
        );
        assert!(sign_pq(&store, &keys.key_id, b"m", b"", &mut counter_random()).is_err());
        assert!(sign(&store, &keys.key_id, b"m").is_ok());
        // Adding the post-quantum halves leaves the P-256 keys untouched.
        let pq = create_pq(&store, &keys.key_id, &mut counter_random()).unwrap();
        for (account, secret) in &p256_secrets {
            assert_eq!(store.secrets.borrow().get(account), Some(secret));
        }
        assert_eq!(pq_publics(&store, &keys.key_id), Ok(Some(pq)));
        let peer = public_bytes(&random_secret(&mut counter_random()).unwrap());
        assert!(derive(&store, &keys.key_id, &peer).is_ok());
    }

    #[test]
    fn delete_removes_the_post_quantum_seeds_too() {
        let store = MemoryStore::default();
        let mut random = counter_random();
        let mut device = || {
            let keys = create(&store, &mut random).expect("create");
            let pq = create_pq(&store, &keys.key_id, &mut random).expect("create_pq");
            (keys, pq)
        };
        let (keys, _) = device();
        let (other, other_pq) = device();
        assert_ne!(keys.key_id, other.key_id);
        assert_eq!(store.secrets.borrow().len(), 8);
        delete(&store, &keys.key_id).expect("delete");
        assert_eq!(store.secrets.borrow().len(), 4);
        assert!(store
            .secrets
            .borrow()
            .keys()
            .all(|account| account.starts_with(&other.key_id)));
        assert_eq!(pq_publics(&store, &keys.key_id), Ok(None));
        assert!(decapsulate(&store, &keys.key_id, &[0u8; ML_KEM_CIPHERTEXT_BYTES]).is_err());
        assert_eq!(pq_publics(&store, &other.key_id), Ok(Some(other_pq)));
        delete(&store, &other.key_id).expect("delete");
        assert!(store.secrets.borrow().is_empty());
    }

    #[test]
    fn a_partial_post_quantum_pair_is_completed_not_replaced() {
        let store = MemoryStore::default();
        let keys = created(&store);
        let ml_kem_seed = sequence(0x10, ML_KEM_SEED_BYTES);
        store
            .put(&ml_kem_account(&keys.key_id), &ml_kem_seed)
            .unwrap();
        assert_eq!(pq_publics(&store, &keys.key_id), Ok(None));
        let pq = create_pq(&store, &keys.key_id, &mut counter_random()).unwrap();
        assert_eq!(
            store.secrets.borrow()[&ml_kem_account(&keys.key_id)],
            ml_kem_seed
        );
        assert_eq!(
            pq.ml_kem_public_key,
            ml_kem_public(&ml_kem_key(&ml_kem_seed).unwrap())
        );
    }

    #[test]
    fn a_failed_post_quantum_creation_is_finished_by_a_retry() {
        let store = MemoryStore::default();
        let keys = created(&store);
        let p256_secrets = store.secrets.borrow().clone();
        let failing = MemoryStore {
            secrets: RefCell::new(p256_secrets.clone()),
            fail_account: Some(ml_dsa_account(&keys.key_id)),
            ..MemoryStore::default()
        };
        assert_eq!(
            create_pq(&failing, &keys.key_id, &mut counter_random()),
            Err("store failed".to_string())
        );
        // The ML-KEM seed it added stays: its public key was never returned,
        // and removing it could race a concurrent call that returned it.
        let ml_kem_seed = failing.secrets.borrow()[&ml_kem_account(&keys.key_id)].clone();
        assert_eq!(failing.secrets.borrow().len(), 3);
        assert_eq!(pq_publics(&failing, &keys.key_id), Ok(None));
        // A retry keeps that seed and adds the missing half.
        let retry = MemoryStore {
            secrets: RefCell::new(failing.secrets.borrow().clone()),
            ..MemoryStore::default()
        };
        let pq = create_pq(&retry, &keys.key_id, &mut counter_random()).unwrap();
        assert_eq!(
            retry.secrets.borrow()[&ml_kem_account(&keys.key_id)],
            ml_kem_seed
        );
        assert_eq!(
            pq.ml_kem_public_key,
            ml_kem_public(&ml_kem_key(&ml_kem_seed).unwrap())
        );
        // Randomness failing before anything is added stores nothing.
        let mut no_entropy = |_: &mut [u8]| Err::<(), String>("no entropy".to_string());
        assert_eq!(
            create_pq(&store, &keys.key_id, &mut no_entropy),
            Err("no entropy".to_string())
        );
        assert_eq!(*store.secrets.borrow(), p256_secrets);
    }

    #[test]
    fn a_seed_another_process_added_first_is_kept_not_overwritten() {
        for (theirs_account, theirs_len) in [
            (ml_kem_account as fn(&str) -> String, ML_KEM_SEED_BYTES),
            (ml_dsa_account, ML_DSA_SEED_BYTES),
        ] {
            let store = MemoryStore::default();
            let keys = created(&store);
            let account = theirs_account(&keys.key_id);
            let theirs = sequence(0x60, theirs_len);
            // The other process adds its seed after this call found the
            // account empty and before this call's own add.
            let (target, seed) = (account.clone(), theirs.clone());
            *store.before_add.borrow_mut() = Some((
                account.clone(),
                Box::new(move |store: &MemoryStore| {
                    assert!(store.add(&target, &seed).unwrap());
                }),
            ));
            let pq = create_pq(&store, &keys.key_id, &mut counter_random()).unwrap();
            assert_eq!(store.secrets.borrow()[&account], theirs);
            assert_eq!(pq_publics(&store, &keys.key_id), Ok(Some(pq.clone())));
            if theirs_len == ML_KEM_SEED_BYTES {
                assert_eq!(
                    pq.ml_kem_public_key,
                    ml_kem_public(&ml_kem_key(&theirs).unwrap())
                );
            } else {
                assert_eq!(
                    pq.ml_dsa_public_key,
                    ml_dsa_public(&ml_dsa_key(&theirs).unwrap())
                );
            }
        }
    }

    #[test]
    fn a_seed_removed_between_a_duplicate_add_and_its_read_fails_the_call() {
        let store = MemoryStore::default();
        let keys = created(&store);
        let account = ml_kem_account(&keys.key_id);
        // Another process adds a seed and removes it again before this
        // call reads the winner back.
        let target = account.clone();
        *store.before_add.borrow_mut() = Some((
            account.clone(),
            Box::new(move |store: &MemoryStore| {
                store.secrets.borrow_mut().insert(target, vec![0x61; 64]);
            }),
        ));
        let racing = RacingRead {
            store: &store,
            vanish: account.clone(),
            gets: Cell::new(0),
        };
        assert_eq!(
            create_pq(&racing, &keys.key_id, &mut counter_random()),
            Err(
                "This device's post-quantum key was removed while it was being created."
                    .to_string()
            )
        );
    }

    /// The second read of `vanish` finds it gone, as after another
    /// process's delete.
    struct RacingRead<'a> {
        store: &'a MemoryStore,
        vanish: String,
        gets: Cell<usize>,
    }

    impl SecretStore for RacingRead<'_> {
        fn put(&self, account: &str, secret: &[u8]) -> Result<(), String> {
            self.store.put(account, secret)
        }
        fn add(&self, account: &str, secret: &[u8]) -> Result<bool, String> {
            self.store.add(account, secret)
        }
        fn get(&self, account: &str) -> Result<Option<Vec<u8>>, String> {
            if account == self.vanish {
                self.gets.set(self.gets.get() + 1);
                if self.gets.get() == 2 {
                    self.store.secrets.borrow_mut().remove(account);
                }
            }
            self.store.get(account)
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            self.store.delete(account)
        }
    }

    #[test]
    fn a_delete_racing_a_creation_leaves_no_seeds_behind() {
        // The delete runs in full just before either seed's add: after the
        // creation checked the signing key, before it wrote anything.
        for account in [ml_kem_account as fn(&str) -> String, ml_dsa_account] {
            let store = MemoryStore::default();
            let keys = created(&store);
            let key_id = keys.key_id.clone();
            *store.before_add.borrow_mut() = Some((
                account(&keys.key_id),
                Box::new(move |store: &MemoryStore| delete(store, &key_id).unwrap()),
            ));
            assert_eq!(
                create_pq(&store, &keys.key_id, &mut counter_random()),
                Err("This device's key is not in the Keychain.".to_string())
            );
            assert!(
                store.secrets.borrow().is_empty(),
                "{:?}",
                store.secrets.borrow().keys()
            );
        }
        // A delete before the ML-KEM add, then a failing ML-DSA add: the
        // ML-KEM seed this call added is still removed.
        let mut store = MemoryStore::default();
        let keys = created(&store);
        store.fail_account = Some(ml_dsa_account(&keys.key_id));
        let key_id = keys.key_id.clone();
        *store.before_add.borrow_mut() = Some((
            ml_kem_account(&keys.key_id),
            Box::new(move |store: &MemoryStore| delete(store, &key_id).unwrap()),
        ));
        assert_eq!(
            create_pq(&store, &keys.key_id, &mut counter_random()),
            Err("This device's key is not in the Keychain.".to_string())
        );
        assert!(
            store.secrets.borrow().is_empty(),
            "{:?}",
            store.secrets.borrow().keys()
        );
        // A delete after the creation finished removes the seeds itself.
        let store = MemoryStore::default();
        let (keys, _) = with_pq(&store);
        delete(&store, &keys.key_id).unwrap();
        assert!(store.secrets.borrow().is_empty());
    }

    #[test]
    fn refuses_post_quantum_operations_on_bad_input() {
        let store = MemoryStore::default();
        let (keys, _) = with_pq(&store);
        let id = keys.key_id.as_str();
        for bad in [
            "",
            "dk_",
            "dk_XYZ",
            "../dk_00",
            "dk_0123456789abcdef0123456789ABCDEF",
        ] {
            assert!(
                create_pq(&store, bad, &mut counter_random()).is_err(),
                "{bad}"
            );
            assert!(pq_publics(&store, bad).is_err(), "{bad}");
            assert!(decapsulate(&store, bad, &[0u8; ML_KEM_CIPHERTEXT_BYTES]).is_err());
            assert!(sign_pq(&store, bad, b"m", b"", &mut counter_random()).is_err());
        }
        for len in [0, ML_KEM_CIPHERTEXT_BYTES - 1, ML_KEM_CIPHERTEXT_BYTES + 1] {
            assert_eq!(
                decapsulate(&store, id, &vec![0u8; len]),
                Err("Expected a 1088-byte ML-KEM-768 ciphertext.".to_string())
            );
        }
        assert_eq!(
            sign_pq(
                &store,
                id,
                b"m",
                &[0u8; ML_DSA_MAX_CONTEXT_BYTES + 1],
                &mut counter_random()
            ),
            Err("The signing context is longer than 255 bytes.".to_string())
        );
        assert_eq!(
            sign_pq(
                &store,
                id,
                &vec![0u8; MAX_MESSAGE_BYTES + 1],
                b"",
                &mut counter_random()
            ),
            Err("The message to sign is too large.".to_string())
        );
        let mut no_entropy = |_: &mut [u8]| Err::<(), String>("no entropy".to_string());
        assert_eq!(
            sign_pq(&store, id, b"m", b"", &mut no_entropy),
            Err("no entropy".to_string())
        );
        // No P-256 key under the id: nothing is created for it.
        let unknown = format!("{KEY_ID_PREFIX}{}", "cd".repeat(KEY_ID_HEX_BYTES));
        assert!(create_pq(&store, &unknown, &mut counter_random()).is_err());
        assert!(!store
            .secrets
            .borrow()
            .keys()
            .any(|a| a.starts_with(&unknown)));
        // A seed of the wrong length is reported as damaged, never replaced.
        store.put(&ml_dsa_account(id), &[1u8; 31]).unwrap();
        assert_eq!(pq_publics(&store, id), Err(damaged()));
        assert_eq!(create_pq(&store, id, &mut counter_random()), Err(damaged()));
        assert_eq!(
            sign_pq(&store, id, b"m", b"", &mut counter_random()),
            Err(damaged())
        );
        assert_eq!(store.secrets.borrow()[&ml_dsa_account(id)], vec![1u8; 31]);
        store.put(&ml_kem_account(id), &[1u8; 65]).unwrap();
        assert_eq!(
            decapsulate(&store, id, &[0u8; ML_KEM_CIPHERTEXT_BYTES]),
            Err(damaged())
        );
    }

    /// Computed once with `@noble/post-quantum` 0.7.1 (the browser's
    /// ML-KEM and ML-DSA) in Node: `ml_kem768.keygen(seed)`,
    /// `ml_kem768.encapsulate(publicKey, m)`, `ml_dsa65.keygen(xi)` and
    /// `ml_dsa65.sign(message, secretKey, { context, extraEntropy })`, with
    /// the inputs below; long outputs are pinned as SHA-256 digests. The
    /// desktop keys must be byte-identical to the ones the web code makes.
    #[test]
    fn matches_noble_post_quantum() {
        let key_id = format!("{KEY_ID_PREFIX}{}", "ef".repeat(KEY_ID_HEX_BYTES));
        let store = MemoryStore::default();
        store
            .put(&ml_kem_account(&key_id), &sequence(0x00, 64))
            .unwrap();
        store
            .put(&ml_dsa_account(&key_id), &sequence(0x40, 32))
            .unwrap();
        let pq = pq_publics(&store, &key_id).unwrap().unwrap();
        assert_eq!(
            sha256_hex(&pq.ml_kem_public_key),
            "0b7934c83125c788995e2ba6bd761e33046b3e40571be53e023309a29f398cc9"
        );
        assert_eq!(
            sha256_hex(&pq.ml_dsa_public_key),
            "ddf723ba0cc75408d1a3a8dc48f8302bfc25bd2cacf9374c28d861deea3a7184"
        );
        // noble's ml_kem768.encapsulate(publicKey, m = 0x80..0x9f).
        let ciphertext = unhex(
            "04c1e43bd82139e4600aa87fddc0793f7c147e0eb7dccc377f019d22c16ecdcbd22e05bb45e2fd38ca184e7bcc5bb504\
        cdc13fc6d915cc029057311814bd916923de25330a22a53b6061dc17d892c437276108f1cb12bbbb37dce17eb4fecff6\
        8859850dbac4e0b6fc218a24caa82a4434b0886e63e824632aa32b0dce207636cbeb40a22b8432c094f07f54af3793d6\
        449322066890576e7d191347e34578f264c5406379e7c0c46dbc1857dcd07ced02dd14a5e882cb8073a0906ae293e7a6\
        39499321751b7d9b3de1e38eebf20fc0957fe72643106eb8a87b3862e680c235d99a7e432f7bce65ccbed16973ed46f2\
        3c207e4096a563a945a867feaadb2a01d570d3bff7585c5f276a23e8f8995076904f89d0d044acf66a93550309326731\
        ef4c0509047015e0068862de943e84cc9fab33850c86e295dca82d44b3ce236c186aad8120d9134d4f6597e7278534f4\
        2339286987c06c4ba0d52c82e451041106ceddb3c6154d72a8214de6ab4e7af96623684a36130d96498698724e4b5fe0\
        2f98e602e5d89f35335412bb7d3d9350bd61b99dd8f529b8f61e5d4f6cb78733d3048e491f3296fb9972ca8af4338702\
        87f2ee52ccf487166d7edbbafe475bd30c1aa831e5c34975e9b227c5005cce483d9feac2b392efbe5e7c1b81d72d61ef\
        6a9c55f37170c694b40bae5e6b89274b25613db3de07d426bfb21db9a8f8cd2beb8756fdc9af863c904c2ff9453d21ce\
        147c96c56e2e052dfaea6ad0ec6dc7eba35af185d2df99ee3d0ae22886d3135da04d90dc384857d128d38ea128f794d3\
        7d7c2dc74d5406455f04be7d75b5bcffc2b20fa34a5cb633c53874a3930abf387f16f5b0da53320dc5747956015f28a6\
        ab54519d0528e4fe56515ace0109cbea117fefae7846e4c167734880ea6adb062abb7a530f5855133017fcdf4b256178\
        81eb16538bf69f363d6f4bf9800b3687e0b18f63489a5da21acb78258f36c30e76b6d268c77131df64e8625aaf8fd1d4\
        3de92a1fa8578fb22ccde5b97e840fe97503c612199e7e99d7b4849035b3bd274228de0ad486fb788017e2124e34ebfb\
        0885cfa1c5445d12f64da3694ca0eee205506950a08495f1be86ba0d756ce35c599e9507a3dbeea8403f78e71e1f0972\
        a4b95519d34ab20b302a93902139666a6000f4549ed2db07ae211733c9050a10153dd55f3b02e9c345ffb4a58c0bd2ca\
        34e23c3d3dc45ecd875321420f921527e7d1de27bf9525ae4c014ab52d147771be029d1dc18352d93f47c3ac7a2d2d60\
        04d1a70da2207cb7de664166e2be537fdee44d9697f9a5ad80934cf189cd34c6160f05852de601efc8e745543369ca94\
        d7d6f661de020c32b63fffa0e5f85da87494f8286b49f03a3e3006df6a8b9cbc4dd7846809d24d23d0a1ae191cb8fd19\
        46d713762a14a2c4e68927774570c1f6e472047550ed8b83e5a77cc150d700f80433502daf12c33da4409e0f776add4b\
        990dc6ed9a4202ea3eca5dec9fbe0281ca2e9e62c218d3dc5cd92ffc040a9ce0",
        );
        assert_eq!(
            *decapsulate(&store, &key_id, &ciphertext).unwrap(),
            unhex("ef91db44b6cd5b2c50f483481a3d6e2a08cc149764fcb8dc568851332da45ed9")
        );
        let message = b"openzcad device pq vector";
        let context = b"OpenZCAD E2EE hybrid";
        let hedged = sign_pq(
            &store,
            &key_id,
            message,
            context,
            &mut fixed_random(sequence(0xa0, 32)),
        )
        .unwrap();
        assert_eq!(
            sha256_hex(&hedged),
            "9ab68ebd3a777466b9400be3d7f8d7a5735bdf40f00719bba802242d0d838c16"
        );
        let key = ml_dsa_key(&sequence(0x40, 32)).unwrap();
        let deterministic =
            ml_dsa_sign_with(&key, message, context, &ml_dsa::B32::default()).unwrap();
        assert_eq!(
            sha256_hex(&deterministic),
            "cf1e3f77b6e84327eb6214ac1a65bd43b77dedb6f01d3ab188393cac93956733"
        );
    }

    /// `cross_vectors.txt`: `name:` lines, each followed by indented hex.
    fn read_cross_vectors(text: &str) -> HashMap<String, Vec<u8>> {
        let mut vectors = HashMap::new();
        let mut name: Option<String> = None;
        let mut value = String::new();
        for line in text.lines().filter(|line| !line.starts_with('#')) {
            if let Some(hex) = line.strip_prefix("  ") {
                value.push_str(hex.trim());
            } else if let Some(next) = line.strip_suffix(':') {
                if let Some(done) = name.replace(next.to_string()) {
                    vectors.insert(done, unhex(&std::mem::take(&mut value)));
                }
            } else {
                assert!(line.trim().is_empty(), "unexpected line {line:?}");
            }
        }
        if let Some(done) = name {
            vectors.insert(done, unhex(&value));
        }
        vectors
    }

    /// The vectors `test/desktop-pq-cross-vectors.test.ts` checks against
    /// `@openzcad/crypto`: what this crate produces through the store, the
    /// path every Tauri command takes, must be byte for byte what noble
    /// produces and verifies.
    #[test]
    fn matches_the_shared_cross_vectors() {
        let vectors = read_cross_vectors(include_str!("cross_vectors.txt"));
        let get = |name: &str| vectors.get(name).unwrap_or_else(|| panic!("no {name}"));
        let key_id = format!("{KEY_ID_PREFIX}{}", "cd".repeat(KEY_ID_HEX_BYTES));
        let store = MemoryStore::default();
        store
            .put(&ml_kem_account(&key_id), get("ml_kem_seed"))
            .unwrap();
        store
            .put(&ml_dsa_account(&key_id), get("ml_dsa_seed"))
            .unwrap();
        let pq = pq_publics(&store, &key_id).unwrap().unwrap();
        assert_eq!(&pq.ml_kem_public_key, get("ml_kem_public_key"));
        assert_eq!(&pq.ml_dsa_public_key, get("ml_dsa_public_key"));
        assert_eq!(
            *decapsulate(&store, &key_id, get("ciphertext")).unwrap(),
            *get("shared_secret")
        );
        let statement_label = b"OpenZCAD E2EE v2 device approval grant hybrid signature";
        assert_eq!(
            *get("message"),
            [statement_label.as_slice(), get("statement")].concat()
        );
        assert_eq!(get("context").as_slice(), b"OpenZCAD E2EE hybrid");
        let signature = sign_pq(
            &store,
            &key_id,
            get("message"),
            get("context"),
            &mut fixed_random(get("signing_randomness").clone()),
        )
        .unwrap();
        assert_eq!(&signature, get("signature"));
        assert!(verifies(
            &pq.ml_dsa_public_key,
            get("message"),
            get("context"),
            &signature
        ));
    }

    #[test]
    fn ml_kem_matches_acvp() {
        use super::acvp_vectors::*;
        #[allow(deprecated)]
        use ml_kem::ExpandedKeyEncoding;
        for vector in ML_KEM_KEY_GEN {
            let seed = [unhex(vector.d), unhex(vector.z)].concat();
            let key = ml_kem_key(&seed).unwrap();
            assert_eq!(
                sha256_hex(&ml_kem_public(&key)),
                vector.ek_sha256,
                "{}",
                vector.tc_id
            );
            #[allow(deprecated)]
            let expanded = key.to_expanded_bytes();
            assert_eq!(sha256_hex(&expanded), vector.dk_sha256, "{}", vector.tc_id);
        }
        for vector in ML_KEM_ENCAPSULATION {
            let ek = unhex(vector.ek);
            let key = ml_kem::EncapsulationKey768::new(
                &ml_kem::Key::<ml_kem::EncapsulationKey768>::try_from(&ek[..]).unwrap(),
            )
            .unwrap();
            let m = ml_kem::B32::try_from(&unhex(vector.m)[..]).unwrap();
            let (ciphertext, secret) = key.encapsulate_deterministic(&m);
            assert_eq!(sha256_hex(&ciphertext), vector.c_sha256, "{}", vector.tc_id);
            assert_eq!(secret.to_vec(), unhex(vector.k), "{}", vector.tc_id);
        }
        let reasons: Vec<_> = ML_KEM_DECAPSULATION.iter().map(|v| v.reason).collect();
        assert_eq!(reasons, ["valid decapsulation", "modified ciphertext"]);
        for vector in ML_KEM_DECAPSULATION {
            let dk = unhex(vector.dk);
            #[allow(deprecated)]
            let key = DecapsulationKey768::from_expanded_bytes(
                &ml_kem::ml_kem_768::ExpandedDecapsulationKey::try_from(&dk[..]).unwrap(),
            )
            .unwrap();
            let ciphertext = MlKemCiphertext::try_from(&unhex(vector.c)[..]).unwrap();
            assert_eq!(
                *decapsulate_with(&key, &ciphertext),
                unhex(vector.k),
                "{}",
                vector.tc_id
            );
        }
    }

    #[test]
    fn ml_dsa_matches_acvp() {
        use super::acvp_vectors::*;
        for vector in ML_DSA_KEY_GEN {
            let key = ml_dsa_key(&unhex(vector.seed)).unwrap();
            assert_eq!(
                sha256_hex(&ml_dsa_public(&key)),
                vector.pk_sha256,
                "{}",
                vector.tc_id
            );
            #[allow(deprecated)]
            let expanded = key.to_expanded();
            assert_eq!(sha256_hex(&expanded), vector.sk_sha256, "{}", vector.tc_id);
        }
        let mut deterministic = 0;
        for vector in ML_DSA_SIG_GEN {
            let sk = unhex(vector.sk);
            #[allow(deprecated)]
            let key = ExpandedSigningKey::<MlDsa65>::from_expanded(
                &ml_dsa::ExpandedSigningKeyBytes::<MlDsa65>::try_from(&sk[..]).unwrap(),
            );
            let rnd = ml_dsa::B32::try_from(&unhex(vector.rnd)[..]).unwrap();
            if rnd == ml_dsa::B32::default() {
                deterministic += 1;
            }
            let signature =
                ml_dsa_sign_with(&key, &unhex(vector.message), &unhex(vector.context), &rnd)
                    .unwrap();
            assert_eq!(signature.len(), ML_DSA_SIGNATURE_BYTES);
            assert_eq!(
                sha256_hex(&signature),
                vector.signature_sha256,
                "{}",
                vector.tc_id
            );
        }
        // Both the deterministic and the hedged variant are covered.
        assert!(deterministic > 0 && deterministic < ML_DSA_SIG_GEN.len());
    }
}
