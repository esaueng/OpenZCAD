---
row: L20
---

Stage (b) library groundwork: the ML-DSA-65 primitive (`packages/crypto/src/ml-dsa.ts`, seed-stored keys, hedged signing) and the hybrid signature format `u8 2 | ECDSA r ‖ s | ML-DSA-65 signature` over `v2 <kind> hybrid signature` with context `OpenZCAD E2EE hybrid` (`hybrid-signature.ts`), exported from `@openzcad/crypto/post-quantum` only, with NIST ACVP ML-DSA-65 vectors, a pinned hybrid vector and refusal, fuzz and real-browser tests (`ml-dsa.test.ts`, `hybrid-signature.test.ts`, `vectors.test.ts`). No statement kind uses it yet.
