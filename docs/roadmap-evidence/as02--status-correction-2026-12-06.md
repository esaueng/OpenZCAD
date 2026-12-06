---
row: AS02
state: Complete
---

Status correction (2026-12-06 ledger review): Partial → Complete. The row calls for typed rigid, revolute, slider, cylindrical and ball joints, DOF-aware drag previews, saved transforms and conflict handling. Joint creation, solved drag and refusal coverage live in `test/assembly-commands.test.ts`, `apps/web/src/lib/assembly/assemblyDrag.test.ts` and `test/e2e/assembly.spec.ts`. `apps/web/src/lib/assembly/assemblyPersistence.test.ts` verifies offline and reopened poses and conflicting collaborative changes. Closed loops belong to AS09.
