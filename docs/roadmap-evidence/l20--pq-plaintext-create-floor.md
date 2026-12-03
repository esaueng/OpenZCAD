---
row: L20
---

Two #2618 release blockers closed: a switched account no longer gets a
plaintext project when the session and config reads both fail, or when
another tab records the floor after the new-project decision. The Worker
refuses a plaintext create, adoption or copy for an account past its
post-quantum floor (409 `E2EE_PQ_ENCRYPTION_REQUIRED`) unless its stored
"off" was written after the floor, whatever the rollout flags say; classical
accounts are unchanged. The browser re-checks the floor at the send gate
(`projectWriteGate.ts`) and fails closed when the session cannot be read
and any account on this browser has switched. Regression:
`test/e2ee-pq-plaintext-create.test.ts`,
`apps/web/src/lib/projectRequestContext.test.ts`,
`apps/web/src/lib/projectFormatLoads.test.ts`. The switch stays off until
#2618 is empty.
