---
row: L20
---

Stage (b) Worker fences (wave 3B, PR #PR_NUMBER; closes ADR-024 open issue 2): after an account's PQ floor, account-key deliveries are Seal 2 only, with exact per-purpose lengths (append, setup, identity replacement and read-only approval), and pending devices and un-migrated credentials receive nothing new. The epoch-wrap fence gates every path that stores project-key and rejoin-PSK wraps (Commit sequencer, group creation, encrypted-project creation, group reset, `POST …/keys`) with retryable `E2EE_ACCOUNT_KEY_STALE` and `E2EE_PQ_UPGRADE_REQUIRED` refusals, and the client keeps a refused epoch until its wraps are stored. Historical Seal 1 wraps survive rotation, checked against the floor's hash (`apps/web/worker/e2eePqAccountKeys.ts`, `e2eePqFloor.ts`, `test/e2ee-pq-epoch-fence.test.ts`, `test/e2ee-project-groups.test.ts`).
