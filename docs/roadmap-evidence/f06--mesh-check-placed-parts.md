---
row: F06
---

The mesh export check measures the mesh the file writes (#2498): the writers' bodies and posed, unit-scaled solids, so an assembly part is measured where its joint places it (a tilted plate at (250000, −180000, 90000) mm in a centimetre STL measures the 0.0083 mm its float32 facets miss by, not the unplaced part's 0); an active-row check reads its builds' failures as the mesh file does and leaves out what the file holds back, a part the export refuses until the active row is chosen for it is measured as that file writes it, and a row's check reads the row's own held-back bodies; and a selection whose files none of a still-standing check measured says "Not checked yet" rather than "Quality changed" (`test/mesh-check-assembly-placement.test.ts`, `test/mesh-export-pinned-row-failure.test.ts`, `test/configuration-row-active-override.test.ts`, `apps/web/src/worker/geometryWorker.test.ts`, `apps/web/src/components/ExportDialog.test.tsx`).
