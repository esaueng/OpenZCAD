---
row: L20
---

Stage (b) client commit phase, behind `E2EE_PQ_SWITCH_ENABLED` (closed):
`commitPqSwitch` writes the PQ floor in one device-list append after a
from-scratch recovery test (identity ML-DSA-65 half, version 4 floor entry
certifying announced devices and migrated credentials and naming the
contacts head, K₂ by Seal 2 only to certified PQ keys, `previous-account-key`
K₁ under K₂, both identity halves by Seal 2 and `unlock-target-key` version 2
to each migrated credential), restaging on a contacts conflict without a new
ceremony. `migratePqCredential` migrates a passkey after the floor;
`openHistoricalAccount` and `historicalProjectKeys` give an un-migrated one a
read-only K₁ unlock whose reach is stated by K₁ reachability (ADR-024 open
issue 4 resolved). The per-account PQ floor marker
(`apps/web/src/lib/e2ee/pqFloorMarker.ts`) is kept apart from the pin and
refuses replayed pre-floor lists, Seal 1 records and classical
account-scoped writes; `wrapEpochKeys` refuses a key with a Seal 1 copy and
epoch material is kept across the stale-key refusal until a wrap is stored.
Tests: `test/e2ee-pq-switch.test.ts`,
`apps/web/src/lib/e2ee/projectGroupsPqFence.test.ts`,
`apps/web/src/lib/e2ee/pqFloorMarker.test.ts`.
