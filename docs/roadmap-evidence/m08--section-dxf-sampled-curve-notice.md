---
row: M08
---

Section DXF discloses curves it writes as straight segments even when the cut is exact (#2349): DXF R12 has no ellipse or spline entity, so an exact ellipse (an oblique cylinder's wall) is written as a POLYLINE. The exporter now counts those polylines (`sampledCurveCount` in `exact-dxf.ts`, returned by `exportSectionDxf` as `sampledCurves`), the worker carries the count on its export reply, and `writeSectionDxf` adds the existing "Curved edges are written as straight segments." to the success message; the section's Exact badge and area are unchanged. Evidence: `exact-section-document.test.ts` (a 2.5 × 7 mm cylinder tilted to |axis·Y| = 48/65 cut by the Front plane: exact boundary, 26.589 mm² area, one closed POLYLINE, a count of 1 and the announcement; the bored bar counts 0), `sectionOutline.test.ts` and `geometryWorker.test.ts`.
