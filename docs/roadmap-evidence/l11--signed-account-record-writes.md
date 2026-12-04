---
row: L11
---

The sealed settings record and the "Encrypt new projects" preference record
are stored only with an account record write statement signed by a device
the account's newest device list certifies (version 1 before the
post-quantum floor, hybrid after), bound to the account key the newest list
names and fenced on that list, so a session alone can no longer store a
forged or maximum-sequence record (`account-record-signatures.test.ts`,
`sealed-account-settings.test.ts`; #2667 question 4). "Reset cloud
settings" (question 9) moves to a follow-up.
