---
row: AS01
---

Assemble's Parts list can activate an instance, add another instance of its
source as one undo step, and edit a free instance's placement. Joint picking
can target a named instance even when copies overlap. Both instances follow
the same body lineage and keep their saved placements and grounding. A
missing source leaves each named instance and its joints visible as stale
and takes those joints out of the viewport solve. Schema v166 accepts
repeated source IDs through the existing component identity fields.
Coverage in `test/assembly-commands.test.ts`, `assemblyView.test.ts`,
`assemblyPersistence.test.ts`, and `test/e2e/assembly.spec.ts`.
