---
row: L20
---

Switch-release blocker from #2618 (#2664 final re-check): a certified device asking another to confirm its contacts head is no longer relocked by what the server omits or shows unpinned. `readShownDevice` (`apps/web/src/lib/e2ee/accountKeys.ts`) refuses the request when the account read has no current identity, and marks the device as awaiting a grant only when a list verified under this browser's pin lacks it; an identity this browser has not pinned (which, after a lost floor marker, verifies on the server's word alone) keeps the stored mark. Regression tests in `test/e2ee-pq-switch.test.ts` ("a certified device asking to confirm its contacts head", and the lost-marker case under "a compared re-approval after a device-signed recovery-key replacement").
