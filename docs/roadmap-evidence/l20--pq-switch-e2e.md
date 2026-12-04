---
row: L20
---

Stage (b) browser coverage in [#2638](https://github.com/esaueng/OpenZCAD/pull/2638).
`test/e2e/encryption-pq-switch.spec.ts` exercises the switch across devices
against the Worker routes, including reload, version 3 device approval,
historical unlock and passkey migration. CI smoke runs the rollout gate
cases. The full `@pq-stage-b` scenario runs separately.
