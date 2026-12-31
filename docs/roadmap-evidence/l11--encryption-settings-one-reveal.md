---
row: L11
---

Settings › Encryption is drawn once. It waits behind one placeholder and appears with its people, "Encrypt new projects" and status line already filled in, where it used to change layout several times while each part loaded. Opened again while the keys stay unlocked, it is drawn at once from what it last showed and is read and verified again behind that. That memory belongs to the unlocked account object, so a sign-out, a lock, a verification failure or a key change drops it, and an answer whose read began under earlier keys is not kept. An action cancels the read behind it first, so an older device list cannot be taken for a fork of the one the action just wrote. Regression evidence: `apps/web/src/components/RevealTogether.test.tsx`, `apps/web/src/lib/e2ee/shownEncryption.test.ts`, `apps/web/src/components/EncryptionSettingsLayout.test.tsx`, `apps/web/src/components/ProjectEncryptionPreference.test.tsx`, `test/e2e/encryption-settings.spec.ts`.
