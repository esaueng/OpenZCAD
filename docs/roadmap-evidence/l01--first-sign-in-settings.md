---
row: L01
---

Signing in on a browser that never signed in no longer uploads its default
settings over the account's: untouched settings adopt the account's copy, and
settings changed before signing in are merged onto it one by one (ADR-024,
"First sign-in on a device"; `test/e2e/first-sign-in-settings.spec.ts`,
`settingsMerge.test.ts`).
