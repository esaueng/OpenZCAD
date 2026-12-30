---
row: L11
---

Live revision notices use the verified signer and preserve the saving tab's
acknowledgment for its own encrypted checkpoint. Fresh encrypted projects
skip the missing group lookup before creation while retaining recovery reads
(`test/e2ee-room.test.ts`, `test/e2ee-project-documents.test.ts`).

Encryption settings ask the account only about projects it owns, so opening
them sends no request that is refused for a shared one
(`ExistingProjectEncryption.test.tsx`).
