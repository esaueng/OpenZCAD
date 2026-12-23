---
row: L11
---

An encrypted project no longer keeps the name "Encrypted project" for up to a minute after a reload while the account is unlocked. Two orderings lost the verified name until the shelf's next poll: Settings › Encryption finishing its account load first retired the store the shelf was still opening, and a name verified while the shelf prepared its thumbnails was overwritten by the listing it belonged to. The shelf now reopens a store retired during opening once, for the same unlocked account and never after a rate limit, and applies verified names again when it publishes. Regression evidence: `apps/web/src/lib/e2ee/encryptedProjects.test.ts`, `test/e2e/encrypted-projects.spec.ts`.
