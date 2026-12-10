---
row: M05
---

Widening a bore wall stops on the ceiling of a coaxial pocket that exits
through a slanted face ([#2800](https://github.com/esaueng/OpenZCAD/issues/2800)):
a pocket wall is recognised from the ceiling's full circle and any part of
the wall running on past the ceiling, whatever the shape of its far rim. A Ø4
bore over a Ø6 pocket rising from a slanted underside to Z=7 widens to Ø8 or
Ø5 with the ceiling kept at Z=7 rather than sunk by the cutter's overtravel
(`test/stepped-bore-shoulder-resize.test.ts`).
