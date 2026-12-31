---
row: F02
state: Complete
---

The material choice now lives in the project, one per body: `bodyMaterials`
(schema v176), set by the undoable `bodyMaterial.set` command. A material
belongs to a part, so it stays through a hole, fillet, shell, cut, pattern,
reorder, suppression, rollback and undo; a union, a split's pieces, a copy and
a mirror take their source's until given their own. An active configuration
row with a material column still decides for the whole model and leaves each
body's own untouched. No rebuild reads the section. Mass read-outs, per-row
mass, the assembly parts list, Insert project and shares without history use
it. Nothing is written to browser storage any more: an earlier remembered
choice shows only while the project holds no body's material at all, and the
first material chosen in the project drops it
(`test/body-materials.test.ts`, `Inspector.test.tsx`,
`massDensityPreference.test.ts`, `DrawingWorkspace.pinnedRows.test.tsx`,
`project-insert.test.ts`, `on-demand-mass-properties.spec.ts`).
