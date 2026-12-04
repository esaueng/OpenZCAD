---
row: L20
---

Stage (b) rollout canary: the `E2EE_PQ_SWITCH_CANARY_EMAILS` Worker secret
(comma-separated emails matched case- and space-insensitively, or exactly `*`; unset,
empty or a mixed `*` list opens the switch to nobody) narrows `E2EE_PQ_SWITCH_ENABLED` per
account in `isE2eePqSwitchEnabled`, so `/api/e2ee/config` and every Worker
write that `requirePqSwitchOpen` gates (version 4 setup, append and
replacement identity, PQ key announcements, version 3 approval requests)
answer per account. Closing it stops new switches only: an account past its
floor keeps its version 4 writes, and `migratePqCredential` no longer reads
the flag, so a switched account's un-migrated credentials are never
stranded; the commit reports the Worker's `E2EE_PQ_SWITCH_CLOSED` as
`disabled`. The deployment preflight refuses the list in `vars` unless it is
`*`. Runbook: `docs/runbooks/post-quantum-switch-rollout.md`. Tests:
`test/e2ee-pq-switch-canary.test.ts`, `test/e2ee-pq-switch.test.ts`,
`test/e2ee-pq-switch-flag.test.ts`, `test/deployment-config-validator.test.ts`.
