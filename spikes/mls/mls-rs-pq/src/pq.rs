//! The stage (c) PQ provider: mls-rs-crypto-rustcrypto with its HPKE KEM
//! replaced by draft-ietf-hpke-pq `MLKEM768-P256` (KEM 0x0050).
//!
//! - The KEM is rust-hpke 0.15.2's `MlKem768P256`, which is built on the
//!   RustCrypto `ml-kem` 0.3 and `p256` 0.14 crates and carries the draft's
//!   test vectors in its own test suite.
//! - Everything else (HKDF-SHA256, AES-128-GCM, ECDSA P-256 framing
//!   signatures, the HPKE key schedule) is the unchanged RustCrypto suite
//!   0x0002 code, so the private-use suite "otherwise matches 0x0002".
//! - `kem_derive` is overridden. mls-rs-crypto-hpke's generic `derive`
//!   prepends the DHKEM `dkp_prk` extract (RFC 9180 §7.1.3) for every KEM,
//!   which draft-ietf-hpke-pq does not use for its hybrid KEMs. The override
//!   calls the KEM's own `DeriveKeyPair(ikm)` so the suite is interoperable
//!   with any other MLKEM768-P256 implementation.

use hpke::{
    kem::MlKem768P256, Deserializable as HpkeDeserializable, Kem as HpkeKem,
    Serializable as HpkeSerializable,
};
use mls_rs_core::{
    crypto::{
        CipherSuite, CipherSuiteProvider, CryptoProvider, HpkeCiphertext, HpkePsk, HpkePublicKey, HpkeSecretKey, SignaturePublicKey, SignatureSecretKey,
    },
    error::IntoAnyError,
};
use mls_rs_crypto_rustcrypto::{
    aead::Aead, kdf::Kdf, RustCryptoCipherSuite, RustCryptoError, RustCryptoProvider,
};
use mls_rs_crypto_traits::{KemResult, KemType};
use zeroize::Zeroizing;

/// Private-use code point for "0x0002 with MLKEM768-P256 as the HPKE KEM".
pub const PQ_SUITE: CipherSuite = CipherSuite::new(0xF002);
pub const CLASSICAL_SUITE: CipherSuite = CipherSuite::P256_AES128;
pub const MLKEM768_P256_KEM_ID: u16 = 0x0050;

// ---------------------------------------------------------------------------
// The hybrid KEM, as an mls-rs-crypto-traits KemType

#[derive(Debug, thiserror::Error)]
#[error("MLKEM768-P256: {0}")]
pub struct HybridKemError(pub String);

impl IntoAnyError for HybridKemError {
    fn into_dyn_error(self) -> Result<Box<dyn std::error::Error + Send + Sync>, Self> {
        Ok(Box::new(self))
    }
}

fn kem_err(e: impl std::fmt::Debug) -> HybridKemError {
    HybridKemError(format!("{e:?}"))
}

type K = MlKem768P256;

#[derive(Clone, Copy, Debug, Default)]
pub struct HybridKem;

impl HybridKem {
    /// draft-ietf-hpke-pq DeriveKeyPair(ikm), as rust-hpke implements it.
    pub fn derive(ikm: &[u8]) -> (HpkeSecretKey, HpkePublicKey) {
        let (sk, pk) = K::derive_keypair(ikm);
        (sk.to_bytes().to_vec().into(), pk.to_bytes().to_vec().into())
    }
}

#[cfg_attr(not(mls_build_async), maybe_async::must_be_sync)]
#[cfg_attr(all(target_arch = "wasm32", mls_build_async), maybe_async::must_be_async(?Send))]
#[cfg_attr(all(not(target_arch = "wasm32"), mls_build_async), maybe_async::must_be_async)]
impl KemType for HybridKem {
    type Error = HybridKemError;

    fn kem_id(&self) -> u16 {
        MLKEM768_P256_KEM_ID
    }

    async fn generate_deterministic(
        &self,
        seed: &[u8],
    ) -> Result<(HpkeSecretKey, HpkePublicKey), Self::Error> {
        Ok(Self::derive(seed))
    }

    async fn generate(&self) -> Result<(HpkeSecretKey, HpkePublicKey), Self::Error> {
        let (sk, pk) = K::gen_keypair();
        Ok((sk.to_bytes().to_vec().into(), pk.to_bytes().to_vec().into()))
    }

    fn public_key_validate(&self, key: &HpkePublicKey) -> Result<(), Self::Error> {
        // Checks the length, the ML-KEM encapsulation key's modulus check and
        // that the P-256 half is a valid uncompressed point.
        <K as HpkeKem>::PublicKey::from_bytes(key).map(|_| ()).map_err(kem_err)
    }

    async fn encap(&self, remote_key: &HpkePublicKey) -> Result<KemResult, Self::Error> {
        let pk = <K as HpkeKem>::PublicKey::from_bytes(remote_key).map_err(kem_err)?;
        let (ss, enc) = K::encap(&pk, None).map_err(kem_err)?;
        Ok(KemResult::new(ss.0.to_vec(), enc.to_bytes().to_vec()))
    }

    async fn decap(
        &self,
        enc: &[u8],
        secret_key: &HpkeSecretKey,
        _local_public: &HpkePublicKey,
    ) -> Result<Vec<u8>, Self::Error> {
        let sk = <K as HpkeKem>::PrivateKey::from_bytes(secret_key).map_err(kem_err)?;
        let enc = <K as HpkeKem>::EncappedKey::from_bytes(enc).map_err(kem_err)?;
        let ss = K::decap(&sk, None, &enc).map_err(kem_err)?;
        Ok(ss.0.to_vec())
    }

    fn seed_length_for_derive(&self) -> usize {
        32
    }
}

// ---------------------------------------------------------------------------
// One cipher-suite provider type for both suites

type ClassicalSuite = <RustCryptoProvider as CryptoProvider>::CipherSuiteProvider;
type PqInner = RustCryptoCipherSuite<HybridKem, Kdf, Aead>;

#[derive(Clone)]
pub enum OzSuite {
    Classical(ClassicalSuite),
    Pq(PqInner),
}

#[derive(Clone)]
pub struct OzProvider {
    suites: Vec<CipherSuite>,
}

impl OzProvider {
    /// Both suites, as a client during the transition would run.
    pub fn new() -> Self {
        Self { suites: vec![CLASSICAL_SUITE, PQ_SUITE] }
    }
    pub fn only(suites: Vec<CipherSuite>) -> Self {
        Self { suites }
    }
}

impl Default for OzProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl CryptoProvider for OzProvider {
    type CipherSuiteProvider = OzSuite;

    fn supported_cipher_suites(&self) -> Vec<CipherSuite> {
        self.suites.clone()
    }

    fn cipher_suite_provider(&self, cs: CipherSuite) -> Option<OzSuite> {
        if !self.suites.contains(&cs) {
            return None;
        }
        if cs == CLASSICAL_SUITE {
            return RustCryptoProvider::new().cipher_suite_provider(cs).map(OzSuite::Classical);
        }
        if cs == PQ_SUITE {
            // RustCryptoCipherSuite picks its hash, KDF, AEAD and signer from
            // the suite it is given, so it is built as 0x0002 and
            // `cipher_suite()` reports the private-use code point.
            let base = CLASSICAL_SUITE;
            return RustCryptoCipherSuite::new(base, HybridKem, Kdf::new(base)?, Aead::new(base)?)
                .map(OzSuite::Pq);
        }
        None
    }
}

macro_rules! each {
    ($self:ident, $s:ident => $body:expr) => {
        match $self {
            OzSuite::Classical($s) => $body,
            OzSuite::Pq($s) => $body,
        }
    };
}

type CtxS = <PqInner as CipherSuiteProvider>::HpkeContextS;
type CtxR = <PqInner as CipherSuiteProvider>::HpkeContextR;

#[cfg_attr(not(mls_build_async), maybe_async::must_be_sync)]
#[cfg_attr(all(target_arch = "wasm32", mls_build_async), maybe_async::must_be_async(?Send))]
#[cfg_attr(all(not(target_arch = "wasm32"), mls_build_async), maybe_async::must_be_async)]
impl CipherSuiteProvider for OzSuite {
    type Error = RustCryptoError;
    type HpkeContextS = CtxS;
    type HpkeContextR = CtxR;

    fn cipher_suite(&self) -> CipherSuite {
        match self {
            OzSuite::Classical(s) => s.cipher_suite(),
            OzSuite::Pq(_) => PQ_SUITE,
        }
    }

    async fn hash(&self, data: &[u8]) -> Result<Vec<u8>, Self::Error> {
        each!(self, s => s.hash(data).await)
    }

    async fn mac(&self, key: &[u8], data: &[u8]) -> Result<Vec<u8>, Self::Error> {
        each!(self, s => s.mac(key, data).await)
    }

    async fn aead_seal(
        &self,
        key: &[u8],
        data: &[u8],
        aad: Option<&[u8]>,
        nonce: &[u8],
    ) -> Result<Vec<u8>, Self::Error> {
        each!(self, s => s.aead_seal(key, data, aad, nonce).await)
    }

    async fn aead_open(
        &self,
        key: &[u8],
        ciphertext: &[u8],
        aad: Option<&[u8]>,
        nonce: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, Self::Error> {
        each!(self, s => s.aead_open(key, ciphertext, aad, nonce).await)
    }

    fn aead_key_size(&self) -> usize {
        each!(self, s => s.aead_key_size())
    }

    fn aead_nonce_size(&self) -> usize {
        each!(self, s => s.aead_nonce_size())
    }

    async fn kdf_extract(&self, salt: &[u8], ikm: &[u8]) -> Result<Zeroizing<Vec<u8>>, Self::Error> {
        each!(self, s => s.kdf_extract(salt, ikm).await)
    }

    async fn kdf_expand(
        &self,
        prk: &[u8],
        info: &[u8],
        len: usize,
    ) -> Result<Zeroizing<Vec<u8>>, Self::Error> {
        each!(self, s => s.kdf_expand(prk, info, len).await)
    }

    fn kdf_extract_size(&self) -> usize {
        each!(self, s => s.kdf_extract_size())
    }

    async fn hpke_seal(
        &self,
        remote_key: &HpkePublicKey,
        info: &[u8],
        aad: Option<&[u8]>,
        pt: &[u8],
    ) -> Result<HpkeCiphertext, Self::Error> {
        each!(self, s => s.hpke_seal(remote_key, info, aad, pt).await)
    }

    async fn hpke_open(
        &self,
        ciphertext: &HpkeCiphertext,
        local_secret: &HpkeSecretKey,
        local_public: &HpkePublicKey,
        info: &[u8],
        aad: Option<&[u8]>,
    ) -> Result<Zeroizing<Vec<u8>>, Self::Error> {
        each!(self, s => s.hpke_open(ciphertext, local_secret, local_public, info, aad).await)
    }

    async fn hpke_seal_psk(
        &self,
        remote_key: &HpkePublicKey,
        info: &[u8],
        aad: Option<&[u8]>,
        pt: &[u8],
        psk: HpkePsk<'_>,
    ) -> Result<HpkeCiphertext, Self::Error> {
        each!(self, s => s.hpke_seal_psk(remote_key, info, aad, pt, psk).await)
    }

    async fn hpke_open_psk(
        &self,
        ciphertext: &HpkeCiphertext,
        local_secret: &HpkeSecretKey,
        local_public: &HpkePublicKey,
        info: &[u8],
        aad: Option<&[u8]>,
        psk: HpkePsk<'_>,
    ) -> Result<Zeroizing<Vec<u8>>, Self::Error> {
        each!(self, s => s.hpke_open_psk(ciphertext, local_secret, local_public, info, aad, psk).await)
    }

    async fn hpke_setup_s(
        &self,
        remote_key: &HpkePublicKey,
        info: &[u8],
    ) -> Result<(Vec<u8>, Self::HpkeContextS), Self::Error> {
        each!(self, s => s.hpke_setup_s(remote_key, info).await)
    }

    async fn hpke_setup_r(
        &self,
        enc: &[u8],
        local_secret: &HpkeSecretKey,
        local_public: &HpkePublicKey,
        info: &[u8],
    ) -> Result<Self::HpkeContextR, Self::Error> {
        each!(self, s => s.hpke_setup_r(enc, local_secret, local_public, info).await)
    }

    async fn kem_derive(&self, ikm: &[u8]) -> Result<(HpkeSecretKey, HpkePublicKey), Self::Error> {
        match self {
            OzSuite::Classical(s) => s.kem_derive(ikm).await,
            OzSuite::Pq(_) => Ok(HybridKem::derive(ikm)),
        }
    }

    async fn kem_generate(&self) -> Result<(HpkeSecretKey, HpkePublicKey), Self::Error> {
        each!(self, s => s.kem_generate().await)
    }

    fn kem_public_key_validate(&self, key: &HpkePublicKey) -> Result<(), Self::Error> {
        each!(self, s => s.kem_public_key_validate(key))
    }

    fn random_bytes(&self, out: &mut [u8]) -> Result<(), Self::Error> {
        each!(self, s => CipherSuiteProvider::random_bytes(s, out))
    }

    async fn sign(&self, secret_key: &SignatureSecretKey, data: &[u8]) -> Result<Vec<u8>, Self::Error> {
        each!(self, s => s.sign(secret_key, data).await)
    }

    async fn verify(
        &self,
        public_key: &SignaturePublicKey,
        signature: &[u8],
        data: &[u8],
    ) -> Result<(), Self::Error> {
        each!(self, s => s.verify(public_key, signature, data).await)
    }

    async fn signature_key_generate(
        &self,
    ) -> Result<(SignatureSecretKey, SignaturePublicKey), Self::Error> {
        each!(self, s => s.signature_key_generate().await)
    }

    async fn signature_key_derive_public(
        &self,
        secret_key: &SignatureSecretKey,
    ) -> Result<SignaturePublicKey, Self::Error> {
        each!(self, s => s.signature_key_derive_public(secret_key).await)
    }
}

