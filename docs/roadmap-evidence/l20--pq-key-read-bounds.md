---
row: L20
---

The account read and a contact's device-list lookup serve only the post-quantum key records the current head certifies and those its device announcements name (`MAX_SERVED_PQ_KEY_RECORDS`, 273 at most), not every record the generation keeps. Removed devices' records stay stored, so a switched account that replaces devices in successive rotations no longer commits a rotation whose readback, and every later account read, exceeds D1's 50 MB result limit. The head's hashes are read before the batch and any a concurrent append adds are completed after it. A replaced identity whose key records were pruned after the batch is no longer served with an empty key list; that step and older ones are omitted. The SQLite D1 test adapter now enforces the 50 MB result limit (`apps/web/worker/e2eePqKeys.ts`, `test/e2ee-pq-key-read-bounds.test.ts`, `test/e2ee-pq-approvals.test.ts`).
