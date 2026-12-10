---
row: D02
---

A hole table lists both bores of one hole stacked on an axis (#2824): pieces
of one hole at one place are one row only where their spans along the view
meet end to end or only air lies between them, including where sloped ends
pass each other; with any of their body between them they are a row each,
so a tap and its turned copy joined on one axis, or a feature pattern's
copies a whole-body pattern stacks, are no longer one row. The check reads a
per-body grid of the mesh, so a perforated plate's hundreds of bores across
a slot resolve in well under a second.
Evidence: `test/hole-tables.test.ts` (#2824 cases).
