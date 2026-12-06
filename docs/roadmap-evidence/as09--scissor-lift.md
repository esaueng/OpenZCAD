---
row: AS09
---

Slice 3, scissor lift: a one-stage scissor lift is solved as one block with two closures. Tests read its points from the tree solve, never the solver residual, and check `height² + span² = linkLength²` at the end pivots, equal slide travel, coincident centre pivots at half span and half height, and a level top, all to 1e-4 mm. These hold across the lift's travel, for raised and lowered modes (opposite witnesses when driven from the base slide), for 100 mm and 7.5 mm links, and in inches and metres (`test/assembly-loop-solver.test.ts`). A slide pushed past the links' reach stops short of flat with `loop:singular` and recovers in reverse. An unreachable typed span is refused, and Assemble commits all seven joints as one undo step (`apps/web/src/lib/assembly/loopDrive.test.ts`). A stop is now reported as singular only when the motion ran into the fold.
