---
row: U12
---

Tap to add edges: with a fillet or chamfer armed on held edges, a touch or
pen tap on another edge of the same body adds it and a tap on a held edge
drops it, so several edges round together without Shift; the compact chip
counts them. Taps that add or drop an edge, and the second tap of a double
tap, take the nearest pick instead of stepping the depth cycle, and two quick
taps on two different edges are not a double tap (`apps/web/src/lib/interaction/tapAddsEdge.ts`,
`apps/web/src/components/viewer/tapPicks.ts`, `compact-tap-add-edges.spec.ts`).
