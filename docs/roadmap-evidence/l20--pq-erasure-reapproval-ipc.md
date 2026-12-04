---
row: L20
---

Three #2618 release blockers closed. After an erasure, the same browser
can set the (stable) user id up again through an explicit reset in
Settings › Encryption: offered only while the stored pin or post-quantum
floor marker cannot be satisfied (a refused list, or no account with the
marker still held), confirmed by the user, it forgets that browser's
marker, pin and device keys for the account. Nothing a server answers
clears them (`forgetEarlierAccountTrust`, `EncryptionSettings.tsx`). A
browser holding a switched account's old floor and pin is re-approved by
Compare codes after a device-signed recovery-key replacement: the retry
verifies the new identity through its old pin as the marked identity's
(`markedIdentityPin`) and adopts nothing until the grant verifies. The Mac
app accepts the ML-KEM shared secret as a JSON byte array when Tauri falls
back to its postMessage IPC, zeroes that array, and refuses sparse byte
arrays. Regression: `test/e2ee-pq-switch.test.ts`,
`apps/web/src/lib/e2ee/pqFloorMarker.test.ts`,
`apps/web/src/lib/e2ee/deviceStore.test.ts`,
`apps/web/src/components/EncryptionSettingsForgetEarlier.test.tsx`,
`apps/web/src/lib/desktopBridge.test.ts`.
