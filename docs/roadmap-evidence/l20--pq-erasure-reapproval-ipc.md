---
row: L20
---

Three #2618 release blockers closed. A confirmed account erasure retires
the post-quantum floor marker of the identities this browser held before
the request, as it retires their pin, so the same browser can set the
(stable) user id up again; a marker of any other identity stays, and the
erased identity's marker is refused from then on (`pqFloorMarker.ts`,
`accountErasure.ts`). A browser holding a switched account's old floor and
pin is re-approved by Compare codes after a device-signed recovery-key
replacement: the retry verifies the new identity through its old pin as
the marked identity's (`markedIdentityPin`) and adopts nothing until the
grant verifies. The Mac app accepts the ML-KEM shared secret as a JSON
byte array when Tauri falls back to its postMessage IPC, and zeroes that
array. Regression: `test/e2ee-pq-switch.test.ts`,
`apps/web/src/lib/e2ee/pqFloorMarker.test.ts`,
`apps/web/src/lib/desktopBridge.test.ts`.
