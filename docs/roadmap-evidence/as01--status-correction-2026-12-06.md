---
row: AS01
state: Complete
---

Status correction (2026-12-06 ledger review): Partial → Complete. The row calls for multi-part documents, explicit part switching, transformed instances, offline save/reopen and a parts browser. The Assemble Parts list activates named parts and adds independently placed instances of the same source ([#2691](https://github.com/esaueng/OpenZCAD/pull/2691)). `test/e2e/assembly.spec.ts` verifies activation, independent placement and grounding after offline reopen; `apps/web/src/lib/assembly/assemblyPersistence.test.ts` covers persisted assembly state.
