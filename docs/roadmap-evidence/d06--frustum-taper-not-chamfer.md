---
row: D06
---

A cone wall that runs from one end face to the other is a taper, not a
chamfer: a 1:16 Cone primitive (R13 → R12 over 32, either way up) and a
stepped sleeve's 1:16 taper read as `1.79° taper to the axis (1:16 on
diameter)`, and Auto-dimension plans no chamfer for them. Cone angles are now
read to the axis (Remus publishes them from the radial plane), so a 2 × 4
edge bevel reads `4 × 26.6° chamfer`, not `26 × 63.4°` (#2214;
`drawing-dimension-audit.test.ts`, `drawing-auto-dimension.test.ts`).
