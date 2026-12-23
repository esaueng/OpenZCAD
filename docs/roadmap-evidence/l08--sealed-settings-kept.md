---
row: L08
---

An account that stops encrypting its library keeps its sealed settings until a device that opens them moves them back to readable storage; a locked browser's save no longer replaces them with its own (`test/sealed-account-settings.test.ts`, `accountSettingsSealing.test.ts`).
