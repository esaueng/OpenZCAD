---
row: L20
---

The cancelled-invitations record no longer races an account-key rotation
(#2618, #2661 re-check): a read accepts nothing, and answers nothing, once
the key it classified the record against is replaced, with a synchronous
check the production reader now passes too; a record read as superseded is
re-checked the same way, so a renewal racing the cache update fails closed
instead of renewing a cancelled invitation; a 404 counts as "no route" only
when `/api/e2ee/config` does not report `invitationTombstones`; and the
carry-over kinds run at once, so a hanging config read cannot hold the
pre-rotation tombstone read past `BEFORE_ROTATION_MS`
(`invitationTombstonesRotation.test.ts`, `accountRecordRotation.test.ts`).
