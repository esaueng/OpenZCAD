---
row: L20
---

Stage (b) switch, prepare phase, behind the closed `E2EE_PQ_SWITCH_ENABLED` flag (`apps/web/src/lib/e2ee/pqSwitchPrepare.ts`; no Seal 2 record, account-key change or device-list append): `preparePqSwitch` verifies the existing recovery key end to end before any catch-up (ADR-024 open issue 5), catches up every project, reads the account's stored `project-key` wraps back from the Worker and opens them through the K₁ chain with reachability through key archives, repairs the caught-up epoch from a session at it, and reports each project as covered, repaired, not covered (reason and continuation) or a blocking gap (open issue 3), with real-Worker and MLS regression tests (`test/e2ee-pq-switch-prepare.test.ts`) and unit tests (`pqSwitchPrepare.test.ts`).
