---
row: M16
---

The flat-pattern SVG export now says when it writes a curve as straight segments (#2845). The SVG draws the same outline entities as the DXF, so an elliptical or spline cut-out sampled into a polyline for R12 reaches the SVG as a path of straight `L` segments. The dialog's SVG save now adds the DXF's sentence ("Curved edges are written as straight segments.") from the shared `sampledCurvesNote` whenever `flatPatternSampledCurves` counts any. File contents are unchanged. Evidence: `FlatPatternDialog.test.tsx` (an elliptical cut-out's SVG is one path of 23 `L` segments closed by `Z`, with no arc, and the notice says so). Follow-ups: #2877 (drawing-sheet SVG/DXF), #2878 (exact SVG curves for the flat pattern).
