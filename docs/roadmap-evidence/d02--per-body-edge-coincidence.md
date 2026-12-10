---
row: D02
---

A drawing view's edge coincidence tolerance is now sized per body, not by
the largest body in the view (#2891): a 40 mm part drawn beside a 2,000 mm
body keeps its own 0.05 mm paper tolerance, so edge picking, note, balloon
and datum leaders and Auto-dimension's visible-edge reading no longer take a
neighbouring edge 0.1 mm away for the one named. Where edges of two bodies
compete for one drawn line, each lies on it within its own body's tolerance
and the two tie only within a tenth of the smaller one; every edge is
measured against the closest one (`coincidentOwner`), so the owner of a
drawn segment no longer depends on the order its edges are listed in.
Views drawing one or two coinciding edges of one body are unchanged. By
design, a segment a small body's edge lies on closely stays that edge's even
where a larger body's nearer edge lies on it more loosely. Evidence: `test/drawing-annotations.test.ts` and
`test/drawing-auto-dimension.test.ts` (#2891 cases),
`test/configured-part-annotations.test.ts`.
