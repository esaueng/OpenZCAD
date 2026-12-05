---
row: S06
---

Enter finishes an open sketch from the stage through the same exit as Finish Sketch.
A line or arc chain ends first. Unfinished shapes and pick sequences stay
open, and focused controls, value entry, and the viewport's spline and
exact-placement gestures keep their own Enter.
The finish action waits for queued drawing commits, so a just-placed entity
survives an immediate exit. New sketch work supersedes a pending finish.
The first entity creates the sketch's History row,
and closing an empty sketch adds no row. The History row reopens the same sketch
in Select, with its relations and existing Escape ladder. Evidence:
`sketchEnter.test.ts`, `machine.test.ts`, `sketch-review-fixes.spec.ts`,
`sketch-inference.spec.ts`, and `keyboard-focus-recovery.spec.ts`.
