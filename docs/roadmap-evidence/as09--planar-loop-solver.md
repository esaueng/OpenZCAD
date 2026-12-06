---
row: AS09
---

Slice 2: a pure planar closed-loop solver (`solveAssemblyLoops`, bounded Levenberg–Marquardt over joint values with SVD rank cutoff, tangent-predictor continuation, determinant mode witness, singularity band, closure accepted at 0.001 mm and 1e-5 rad through the tree solve) solves a four-bar and an in-line slider-crank from a driver value; not yet wired to the UI. `test/assembly-loop-solver.test.ts` checks it against the circle-intersection four-bar and `r cos θ ± √(l² − r² sin² θ)` slider-crank oracles on both branches over full turns, Grashof, non-Grashof reach bounds, a change point, the zero-discriminant boundary, unreachable typed values (refused, last accepted pose only), a seed at a fold, passive limits, the step budget, reversed saved order, mm/inch/metre documents and long/short links, and refuses ball joints, skewed axes, ground-induced and coupled loops and a locked triangle.
