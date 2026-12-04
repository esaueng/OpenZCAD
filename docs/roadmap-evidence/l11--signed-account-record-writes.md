---
row: L11
---

The sealed settings record and the "Encrypt new projects" preference record
are stored only with an account record write statement signed by a device
the account's newest device list certifies (version 1 before the
post-quantum floor, hybrid after), fenced on that list, so a session alone
can no longer store a forged or maximum-sequence record. Settings ›
Encryption adds a confirmed "Reset cloud settings" that replaces a sealed
settings record no device can open with this device's settings as a signed
reset (`account-record-signatures.test.ts`,
`sealed-account-settings.test.ts`, `ResetCloudSettings.test.tsx`; #2667
questions 4 and 9).
