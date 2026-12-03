---
row: L20
---

Wave 6C, behind `E2EE_PQ_SWITCH_ENABLED`: the macOS app uses its Keychain
ML-KEM-768 and ML-DSA-65 device keys (PR #2585) through the host-key support
in `@openzcad/crypto` (PR #2604), so their seeds never enter the WebView:
`keychainPqKeys` wraps the host's decapsulate and sign commands, and
`pqDeviceKeys.ts` uses them for the Seal 2 account-key unlock after the floor
and the version 3 approval grant, with a host built before those commands
falling back to the recovery key or a passkey
(`apps/web/src/lib/e2ee/keychainDeviceKeys.ts`,
`apps/web/src/lib/e2ee/pqDeviceKeys.ts`, `test/e2ee-pq-device-keys.test.ts`).
The real WKWebView and Keychain path is verified only on macOS.
