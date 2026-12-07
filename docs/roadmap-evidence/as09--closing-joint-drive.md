---
row: AS09
---

Slice 3, driving a loop from its closing joint: a solved loop's closing
joint, shown before as following its loop with its controls disabled, now
drives the loop from the joint panel like any other of its joints (a gesture
holds the farthest closed pose, a typed value is atomic, a commit is one undo
step). Tests: a Grashof four-bar driven from its coupler-rocker pin against
the diagonal oracle |AD|² = b² + c² − 2bc cos γ = a² + d² − 2ad cos θ (crank to
1e-6°, joint points to 1e-4 mm), stopping as `loop:singular` within 0.05° of
both extremes; a slider-crank driven from its closing slide against
s² + r² − 2rs cos θ = l², stopping within 0.05 mm of l ± r; a typed value past
reach refused (`test/assembly-loop-solver.test.ts`); the panel's controls, a
gesture committed as one undo step and reopened closed, a hold and recovery
at the tie's extreme, and a typed refusal
(`apps/web/src/lib/assembly/loopDrive.test.ts`).
