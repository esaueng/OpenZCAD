---
row: M04
---

Sampled sweep path order (#2841): schema v173 adds `pathOrder: 'chained'` to
a sampled sweep. The build joins the path's lines and arcs end to end and runs
them from the end nearer the profile (nearer its plane, then the profile
itself, as the exact sweep starts; a tie by sketch position), a closed path
counter-clockwise in its sketch, ends joined within the kernel's own join
distance, each curve the way the path goes, so the
solid no longer depends on the order the curves were picked in or the way
each was drawn (a 4 × 2 rectangle along Z 0 → 7 → 20 is 160 in
either order, where the reverse pick swept about 303.03). The sweep tool and
the sweep form write it on every new or edited sampled sweep; a sweep stored
without it takes its curves as stored and replays bit-identically, and an
exact sweep takes none. `assertSweepContentSchema` refuses the field below
v173. Regression evidence: `test/sampled-sweep-path-order.test.ts` (both
orders at 160, a stored pre-fix sweep at its own 303.03, a single line drawn
either way, a three-curve bend in all six orders and both drawing directions,
reversed lines, a closed loop in any order and drawing direction, a line
through the profile, a loop with an arc, a curve far shorter than its
neighbours, the v173 gate on load, create and edit) and
`packages/kernel-adapter/src/exact-sweep-path.test.ts`.
