---
row: L11
---

Issue #2912: an encrypted project opens editable right after New project, Duplicate or Save to my account, instead of "Waiting for project access" until the page's role read loads, so an import made at once is no longer refused. The creation records the owner this device just pinned for the group, the same local answer the role read gives first; nothing comes from the server, and a project the account did not create on this page still waits for its read. Regression evidence: `test/e2ee-created-owner.test.ts`, `apps/web/src/lib/e2ee/useEncryptedMemberRole.test.ts`, `test/e2e/encrypted-content-blobs.spec.ts`.
