---
row: D02
---

A Distance dimension whose targets lie at different depths along the view
direction now says it reports the view-plane gap (#2392): its label ends in
`PROJECTED` on the sheet and in SVG, DXF and PDF exports, and the resolution
carries `projected: true`. The value is unchanged (the gap the view shows,
not the separation in space), and a model edit that changes a target's depth
adds or removes the qualifier on the next resolve. Distances between targets
at one depth are unchanged. Evidence: `test/drawing-distance-dimensions.test.ts`
(#2392 cases).
