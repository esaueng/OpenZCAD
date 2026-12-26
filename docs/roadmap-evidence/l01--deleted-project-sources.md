---
row: L01
---

Permanently deleting a project, from the Trash or on expiry, now also deletes
the imported sources, mesh payloads and reference pictures only it used, their
stored STEP translations and its interaction diagnostics, including those
recorded before an account adopted the project under a new ID. The deletion
records what to release in its own transaction; each release then proves in one
transaction that no other project, save state, undo history, running import or
open share link names the bytes. A copy claims its sources until it is saved,
an account copy that may have been stored without showing its files archived
keeps those here claimed for a day, and a share link copy missing one is
refused. A release stays recorded until the translations are gone too, and an
edit attempt still being recorded is refused. A share link's sources once it is
left, and those left by earlier deletions (after a seven-day grace period), go
in a daily sweep of at most 64 sources, one tab at a time. Regression coverage
in `apps/web/src/lib/sourceBlobCleanup.test.ts`,
`apps/web/src/lib/encryptedCopySources.test.ts`,
`test/encrypted-copy-recovery.test.ts`,
`test/imported-source-duplication.test.ts` and
`apps/web/src/lib/exactSourceResolver.test.ts`.
