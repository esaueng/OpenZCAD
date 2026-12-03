---
row: L20
---

Host-held post-quantum device keys in `@openzcad/crypto`:
`openSealedKeyV2` takes an `ExternalDecapsulationKey` and `signHybrid` an
`ExternalMlDsaSigningKey`, so the macOS host can decapsulate a Seal 2 and
sign a hybrid statement with its Keychain seeds (PR #2585) without them
entering the WebView, as it already does with the P-256 keys
(`packages/crypto/src/seal-v2.ts`, `packages/crypto/src/hybrid-signature.ts`).
Shared cross-implementation vectors pin the RustCrypto `ml-kem`/`ml-dsa`
host to noble byte for byte: public keys, decapsulation and the hedged
signature under the context "OpenZCAD E2EE hybrid"
(`apps/desktop/device-keys/src/cross_vectors.txt`,
`test/desktop-pq-cross-vectors.test.ts`). No application flow uses them yet.
