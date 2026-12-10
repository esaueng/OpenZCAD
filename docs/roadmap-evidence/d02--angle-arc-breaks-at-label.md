---
row: D02
---

An angle dimension's arc breaks where its label lies on it (#2289): the
shared angle layout clips the dimension arc to the label's text bounds, so a
wide or stacked tolerance label (deviation or limits, including DMS with a
decimal comma) is never crossed by the stroke on the sheet or in SVG, PDF and
DXF exports. A label that already cleared the arc keeps its place and the
whole arc. Evidence: `test/drawing-angle-dimensions.test.ts`.
