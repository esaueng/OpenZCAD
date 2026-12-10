---
row: D04
---

A drawing sheet's DXF or SVG export now says when it writes view curves as
straight segments (#2877): `composeSheetPage` marks each projected view line
that bends on the paper (`polylineBendsOnPaper`, a curved edge or silhouette
sampled to the display tolerance) as `sampled`, and the save appends the shared
`Curved edges are written as straight segments.` note the section, face,
CNC-layout and flat-pattern exports use. A section cut from the mesh names its
cut outline straight-sided when every face it crosses is flat
(`ViewProjection.visibleStraight`), so a box's corners are not taken for a
curve. The PDF, a print, does not add the note, and a sheet of straight lines
exports as before. The file contents are unchanged. Evidence:
`test/drawing-dxf-export.test.ts` (#2877 cases) and
`apps/web/src/components/DrawingWorkspace.test.tsx` (#2877 export status).
