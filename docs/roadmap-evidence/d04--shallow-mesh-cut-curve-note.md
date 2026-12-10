---
row: D04
---

A drawing sheet's DXF or SVG export keeps the sampled-curve note for a
shallow curve in a section cut from the mesh far from the origin (#3021): a
long triangle side crossing the cut at a shallow angle no longer inflates the
float32 rounding bound, because the bend test also bounds how far rounding can
move each cut segment across the cut from its triangle's angle to the plane
(`clipBodyToSection`), and takes the smaller bound. A 2 mm slab's 20 m arc 20 m
out is noted; a cut grazing a flat face is still straight-sided. Evidence:
`test/drawing-dxf-export.test.ts` (#3021 case).
