---
row: L20
---

Wave 6C, behind `E2EE_PQ_SWITCH_ENABLED`: the macOS app uses its Keychain
ML-KEM-768 and ML-DSA-65 device keys (PR #2585) without their seeds entering
the WebView. `openSealedKeyV2` takes an `ExternalDecapsulationKey` and
`signHybrid` an `ExternalMlDsaSigningKey`, so the host decapsulates a Seal 2
account key and signs a version 3 approval grant as it already does with the
P-256 keys (`packages/crypto/src/seal-v2.ts`,
`packages/crypto/src/hybrid-signature.ts`,
`apps/web/src/lib/e2ee/keychainDeviceKeys.ts`,
`apps/web/src/lib/e2ee/pqDeviceKeys.ts`,
`test/e2ee-pq-device-keys.test.ts`). Shared cross-implementation vectors pin
the RustCrypto `ml-kem`/`ml-dsa` host to noble byte for byte: public keys,
decapsulation and the hedged signature under the context
"OpenZCAD E2EE hybrid" (`apps/desktop/device-keys/src/cross_vectors.txt`,
`test/desktop-pq-cross-vectors.test.ts`). The real WKWebView and Keychain
path is verified only on macOS.
