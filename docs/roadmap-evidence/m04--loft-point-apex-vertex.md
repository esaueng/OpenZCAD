---
row: M04
---

A Loft Point end now terminates in one vertex at the authored point
([#2326](https://github.com/esaueng/OpenZCAD/issues/2326)): the pinned
kernel's apex loft rings the point with a 1e-6 mm flat square cap, so the
adapter sews the plain loft, less its closing section face, to one exact
planar triangle per closing edge. The rebuild is admitted only for a point on the closing face's outward side, as a valid
closed solid with one new vertex, at the point, measuring the plain loft plus
the analytic pyramid over the closing section; otherwise the kernel build is
kept with a Diagnostics warning giving the cap's measured size. The issue's
three-square run exports 13 STEP faces with a vertex at (13, −7, 54) and
25,088 mm³ (`test/advanced-modeling-features.test.ts`,
`packages/kernel-adapter/src/exact-loft-apex.test.ts`).
