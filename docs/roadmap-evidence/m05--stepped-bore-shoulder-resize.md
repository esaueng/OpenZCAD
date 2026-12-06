---
row: M05
---

Resizing one wall of a stepped bore keeps its shoulder
([#2135](https://github.com/esaueng/OpenZCAD/issues/2135)): at an end the
exact topology identifies as a perpendicular shoulder or a coaxial pocket
ceiling, the wider cutter stops on that plane, cutting the annulus between the
walls where the kernel declines the plain cut
([#2790](https://github.com/esaueng/OpenZCAD/issues/2790)); every other end
keeps the previous cut. The exact solid and its STEP export keep the shoulder
plane, both wall spans and the shoulder's lineage through Apply, a second
resize, undo/redo, reopen and STEP round trip, and slanted bores and
breakouts match the previous results
(`test/stepped-bore-shoulder-resize.test.ts`). Follow-ups: filleted shoulders
([#2785](https://github.com/esaueng/OpenZCAD/issues/2785)), countersunk cuts
along the axis ([#2793](https://github.com/esaueng/OpenZCAD/issues/2793)),
beads, rounds and conical steps
([#2794](https://github.com/esaueng/OpenZCAD/issues/2794)).
