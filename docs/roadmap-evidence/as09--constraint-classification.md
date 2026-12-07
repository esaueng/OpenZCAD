---
row: AS09
---

Slice 3, conflicting, locked and dependent loops. A loop that does not close
names each limit or pin whose release alone would close it nearby, re-read in
full 3D (`loop:no-closure`); it is `loop:over-constrained` only when nothing
else in the loop can move. The joint panel shows a closed loop with zero
mobility as locked, with its inputs disabled, and shows the open-loop note.
Every closed block lists as `dependent` the closing joints whose equations
repeat the rest's by count at that pose, with no diagnostic and no note.
Redundancy is not reported: a numerical travel proof was reviewed in four
rounds, each found a tolerance-sized false "redundant", and it was removed;
redundancy reporting with an exact proof moved to #2867, and the double
parallelogram is no longer reported as redundant. Tests
(`test/assembly-loop-solver.test.ts`): six conflict cases (an unreachable
rocker limit, a reachable rocker range, an out-of-plane loop, two pins, a fully
pinned triangle, a loop no freed limit closes), locked five-bar and triangle,
and as dependent with no claim a double parallelogram driven 60°–120°,
coincident pins (#2811), three pins on one axis and every review round's
tolerance case; panel notes and a double parallelogram drive that commits with
no note (`apps/web/src/lib/assembly/loopDrive.test.ts`).
