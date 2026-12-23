---
row: AS09
---

A stop on a passive limit at an extremum of its coordinate, where the first-order push is zero, is no longer called `loop:singular` (#2812): the refused attempt is repeated from the stop with that limit freed, and the limit is named (`loop:over-constrained`) when it closes on the branch past it by more than the closure tolerance absorbs; a limit the corrector stalls just inside (within `LIMIT_CONTACT`) is named only when that trial shows the push. Tests: a 10/5/20/10 mm four-bar at a crank of acos(−0.25), its rocker capped at its starting (smallest) angle, names the rocker's maximum for a ±1° crank request with one refused attempt, while the uncapped and floor-limited requests reach the circle-intersection oracle; the auxiliary slider held at 0 mm still leaves the fold singular, and a slider maximum 1e-8 mm above it neither takes the name of a clamped rocker limit nor turns a budget stop into a limit stop (`test/assembly-loop-solver.test.ts`, "#2812").
