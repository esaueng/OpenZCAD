---
row: AS02
---

A viewport drag on a ball joint reached from its child side (the parent part hanging from a fixed child) now measures Turn Z about the parent frame's current Z axis, the child frame's Z turned back by the joint's Y and X turns, instead of the fixed child frame's Z; with Y or X nonzero the old axis could turn the reading the wrong way (#2387). Tests: an oblique reversed ball held by a grounded rigid follower, where an orthographic Front pointer over the solver's own grab position reads that Turn Z and stops at the lower limit (`apps/web/src/lib/assembly/assemblyDrag.test.ts`, "turns a reversed ball root about its current Turn Z axis"), and the drag axis matching the parent frame's world Z (`test/assembly-kinematics.test.ts`, "turns a reversed ball about the parent frame’s current Z (#2387)").
