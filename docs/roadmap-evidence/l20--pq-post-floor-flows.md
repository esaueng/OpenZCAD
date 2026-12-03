---
row: L20
---

Stage (b) client flows after an account's PQ floor, behind
`E2EE_PQ_SWITCH_ENABLED` (closed), replacing the refusals wave 4B left
(`apps/web/src/lib/e2ee/pqPostFloor.ts`): account-key rotation on device or
passkey removal in a hybrid version 4 entry, the new key by Seal 2 only to
certified PQ keys, old under new, hybrid revocation cutoffs; a new passkey
with an ML-KEM-768 target, `unlock-target-key` version 2 and Seal 2 records;
a new recovery key as an identity replacement whose genesis is its own
version 4 floor, with a version 2 hybrid transition by the old identity or
this device, accepted by marked browsers only through
`checkPqIdentityReplacement` (fork otherwise), one transition at a time for
a marker several replacements behind; the identity's ML-DSA seed sealed to
a target migrated without it on the next version 4 append, through the
switch's one repair helper; credential enrolment that certifies a new
device with its own PQ keys; the approver's `PqApprovalAccess` over the account routes, with an
identity replacement during a version 3 approval refused on both sides;
the contacts list verified, and written, under the floor rule. Tests:
`test/e2ee-pq-post-floor.test.ts`.
