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
issue 4 resolved), which "Unlock with passkey" now reaches and the project
store reads through. The "Encrypt new projects" record verifies under older
account keys through the account-key history and is MAC'd again under the
current key (fixing the pre-existing refusal after a device or passkey
removal); the switch carries it over to K₂, and after the floor a record
only a pre-floor key verifies is trusted to say "on" only, an "off" failing
safe to encrypted until the user chooses again. The per-account PQ floor marker
(`apps/web/src/lib/e2ee/pqFloorMarker.ts`) is kept apart from the pin and
refuses replayed pre-floor lists, Seal 1 records and classical
account-scoped writes; `requireEpochWrapKey` refuses a key with a Seal 1 copy
before anything is uploaded or cached, and catch-up settles that refusal like
the Worker's. Covered: an interrupted switch (lost network, a lost answer
after the append, a racing device), version 1 project records and a mixed
pre/post-switch log verifying as one chain, and a downgrade replay on the
recovery path.
Tests: `test/e2ee-pq-switch.test.ts`,
`apps/web/src/lib/e2ee/projectGroupsPqFence.test.ts`,
`apps/web/src/lib/e2ee/pqFloorMarker.test.ts`,
`apps/web/src/lib/e2ee/projectPreferences.test.ts`.
