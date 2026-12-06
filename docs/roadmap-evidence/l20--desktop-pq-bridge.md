---
row: L20
---

Wave 6C, behind `E2EE_PQ_SWITCH_ENABLED`: the macOS app uses its Keychain
ML-KEM-768 and ML-DSA-65 device keys (PR #2585) through the host-key support
in `@openzcad/crypto` (PR #2604), so their seeds never enter the WebView.
`keychainPqKeys` wraps the host's decapsulate and sign commands, and
`pqDeviceKeys.ts` uses them for the Seal 2 account-key unlock after the
floor, the version 3 approval grant and the post-floor device-signed
transition. A Keychain device now makes, announces and upgrades to PQ keys
(lifting #2619's fail-closed gate); a host without those commands stays
fail-closed and falls back to the recovery key or a passkey. A cached
Keychain record whose keys the host no longer holds is replaced before any
announcement or certification
(`apps/web/src/lib/e2ee/keychainDeviceKeys.ts`,
`apps/web/src/lib/e2ee/pqDeviceKeys.ts`, `test/e2ee-pq-device-keys.test.ts`,
`test/e2ee-pq-switch.test.ts`). It also closes #2618's native-retry item:
an account write with a send check (`writeRequest`) is readied and sent
once through the desktop and iPad hosts, which hand a 401 back to the
renderer, and the renderer retries after checking again. The check rides on
the request init as a symbol, so wrappers that copy the init (the automatic
migration's fetcher among them) keep it
(`apps/web/src/lib/desktopBridge.ts`, `src/lib/desktopBridge.test.ts`,
`src/lib/nativeShell.test.ts`). The real WKWebView, Keychain and iPad paths
are verified only on Apple hardware.
