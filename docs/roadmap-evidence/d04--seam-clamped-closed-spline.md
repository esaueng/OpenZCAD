---
row: D04
---

A closed uniform B-spline of degree 2 or 3 written seam-clamped now imports
as the same closed control spline its wrapped form gives, limited by its
distinct controls: a 62-control cubic ring (65 SPLINE entries) is no longer
refused, while a 65-distinct-control ring still is. The seam knots are
removed only for a loop whose ends coincide, and only when the periodic curve
reproduces every file control within 1e-9 of their extent; a clamped loop with a corner at its seam still splits
in two (#2245; `dxf-import-curves.test.ts`).
