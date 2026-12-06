---
row: M05
---

Resizing one wall of a stepped bore keeps its shoulder
([#2135](https://github.com/esaueng/OpenZCAD/issues/2135)): at an end the
exact topology identifies as a perpendicular shoulder or the ceiling of a
coaxial pocket bounded by full circles, the wider cutter stops on that plane,
cutting the annulus between the walls where the kernel declines the plain cut
([#2790](https://github.com/esaueng/OpenZCAD/issues/2790)), staged through a
pocket's radius when the new wall runs past it; every other end keeps the
previous cut. The exact solid and its STEP export keep the shoulder
plane, both wall spans and the shoulder's lineage through Apply, a second
resize, undo/redo, reopen and STEP round trip, and slanted bores,
breakouts and a raised pad beside a mouth match the previous results
(`test/stepped-bore-shoulder-resize.test.ts`). Follow-ups: filleted shoulders
([#2785](https://github.com/esaueng/OpenZCAD/issues/2785)), countersunk cuts
along the axis ([#2793](https://github.com/esaueng/OpenZCAD/issues/2793)),
beads, rounds and conical steps
([#2794](https://github.com/esaueng/OpenZCAD/issues/2794)), pockets exiting
through a slanted face
([#2800](https://github.com/esaueng/OpenZCAD/issues/2800)), sub-tolerance
steps ([#2801](https://github.com/esaueng/OpenZCAD/issues/2801)), notched
counterbore mouths
([#2804](https://github.com/esaueng/OpenZCAD/issues/2804)) and a
seam-dependent refusal between counterbores of two sizes
([#2814](https://github.com/esaueng/OpenZCAD/issues/2814)).
