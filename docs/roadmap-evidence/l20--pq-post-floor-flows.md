---
row: L20
---

Stage (b) client flows after an account's PQ floor, replacing the refusals
wave 4B left (`apps/web/src/lib/e2ee/pqPostFloor.ts`). Like the Worker gate,
they are not flag-checked: closing `E2EE_PQ_SWITCH_ENABLED` never reaches an
account that already switched. Account-key rotation on device or passkey
removal in a hybrid version 4 entry, the new key by Seal 2 only to certified
PQ keys, old under new, hybrid revocation cutoffs; a new passkey with an
ML-KEM-768 target, `unlock-target-key` version 2 and Seal 2 records; a new
recovery key as an identity replacement whose genesis is its own version 4
floor, with a version 2 hybrid transition by the old identity or this
device, accepted by marked browsers only through
`checkPqIdentityReplacement` (fork otherwise), one transition at a time for
a marker several replacements behind, including the enrolment that adopts
it; the identity's ML-DSA seed sealed to a target migrated without it on the
next version 4 append, through the switch's one repair helper; credential
enrolment that certifies a fresh browser with its own PQ keys
(`certifyOwnDevicePq`, the #2618 fresh-browser enrolment blocker); an
identity replacement during a version 3 approval refused on the new device's
side; the contacts list verified, and written, under the floor rule. Tests:
`test/e2ee-pq-post-floor.test.ts`.
