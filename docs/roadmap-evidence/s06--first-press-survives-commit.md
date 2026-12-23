---
row: S06
---

A drawing tool's first press is no longer lost (#3305 follow-up): the sketch
renders again as the previous entity's rebuild answers, and a press landing
between such a render and its passive effects had its new anchor cleared, so
the line, circle, rectangle, polygon, arc, ellipse or slot was never drawn.
The viewer now ends a drawing gesture as the render commits. Regression
evidence: `apps/web/src/components/ModelViewer.sketchGesture.test.tsx`.
