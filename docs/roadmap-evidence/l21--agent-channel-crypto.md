---
row: L21
state: Partial
---

B2 channel crypto: `packages/crypto/src/agent-channel.ts` on the `@openzcad/crypto/post-quantum` entry. The three-message handshake is a hybrid of ephemeral ECDH P-256 and ML-KEM-768, combined as in L20's Seal 2. It uses P-256, not the X25519 this row names, because P-256 is the curve L20 and the package use. The key schedule mixes in the 256-bit fragment pairing secret and the transcript hash, and both sides confirm the keys. Frames use direction-separated AES-256-GCM keys, strict sequence numbers and an authenticated close. A replayed, reordered, truncated, oversized (4 MiB) or wrong-role frame ends the session with a typed error. A transcript-bound comparison code covers the fallback path. The specification is in `docs/plans/l21-agent-channel-protocol.md`. Evidence: known-answer vectors re-derived from the spec, refusal and race tests (`agent-channel.test.ts`), seeded fuzzing (`fuzz.test.ts`), and real-browser scenarios on Chromium, WebKit and Firefox. It had an independent security review (PR #2715).
