---
row: F06
---

A custom feature's inputs are values, never references (#2541): an input keyed `sketchId` whose text matches a sketch projecting a failed pin no longer pulls that pin into an export's scope or marks the feature as reading a stale sketch (`featureReferenceData`; `test/configuration-row-shared-build.test.ts`, `apps/web/src/lib/sketchReadProvenance.test.ts`).
