---
row: I04
---

The mesh export's printability check takes edges and refusals from the file each format writes (#2991): a binary STL or PLY its sanitizer would leave without a triangle now refuses the check with the export's own words instead of passing as watertight with no triangles, and the open and non-manifold edges of a binary STL, ASCII STL, 3MF or rebuilt mesh are counted on the triangles the file keeps at the precision it stores them, so a cube whose x faces float32 puts on one plane no longer reads as watertight (`test/mesh-check-written-edges.test.ts`, `mesh-written-precision.test.ts`).
