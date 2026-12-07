---
row: D02
---

Hole tables state what the exact solid has (#2496): a drill point is closed
only where its cone face runs to its apex in the body's topology, so a point
cut off at an exit however narrow (Ø0.2 on a Ø6 bore) reads THRU, and a
sloped exit's non-circular rim is read from its edge points; a modeled tap's
placement is followed down its whole chain of copies instead of four; and of
a tap and its mirror on one axis, each bore takes the placement entering its
own face. Evidence: `test/hole-tables.test.ts` (#2496 cases).
