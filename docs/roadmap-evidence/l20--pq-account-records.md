---
row: L20
---

Stage (b) account-record formats as a library (`packages/crypto/src/devices-pq.ts`, exported from `@openzcad/crypto/post-quantum` only; no application or Worker caller yet): device-list format version 4 with hash-certified ML-DSA-65 and ML-KEM-768 keys, pending devices, the PQ floor naming the contacts inner head and the retained historical wraps, content-addressed post-quantum key records, the classical PQ key announcement, the hybrid identity transition (version 2), device approval grant (version 3, `pk_new` version 2) and revocation cutoffs, switched-list verification (classical to the floor, hybrid from it) and the persisted floor marker, with refusal, size-cap, pinned-vector and fuzz tests (`devices-pq.test.ts`, `vectors.test.ts`, `fuzz.test.ts`).
