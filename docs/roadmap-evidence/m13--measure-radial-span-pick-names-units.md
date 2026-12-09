---
row: M13
---

Measure draws, names and exports what it read. A radial difference now runs
along one radius in the first rim's plane, so rims at different stations no
longer draw a span along the axis, and a zero figure draws no span; its
viewport pill reads `Δr` and the CSV gains a trailing `secondary_label` column
("Parallel distance, radial difference"; #2357). A pick snapped to another
entity's point is named for the entity its own reading comes from, with the
snapped point after it ("Top face, at Circular edge Ø5 mm center"; #2355).
Ø and R sizes in measurement target names state their unit ("Cylindrical face
Ø5 mm" over "Ø 0.196850 in"; #2362). Evidence:
`test/measure-reading-labels.test.ts`, `test/entity-distance-measure.test.ts`.
