---
row: M07
---

A planar face offset the kernel refuses to carry through the blends beside it
is retried as the same offset placed before the fillets and chamfers that end
the body (`offsetBeforeBlends`), in the drag preview and on release; it
commits as one undo step only when every later feature still builds, and a
refusal about the move itself is not retried. A fillet whose picked edge the
new row republishes has that pick rewritten in the same step
(`followMovedEdges`), only when the edge is the one edge between the same two
named faces before and after. The three-route `resize blend`
refusal now reads as the blends not following the move. Coverage:
`test/offset-before-blends.test.ts` (exact kernel),
`offsetBeforeBlends.test.ts`, `useDirectEditCommit.test.tsx`,
`refusalLanguage.test.ts`. Limits and the detection and kernel plan:
[face moves through blends](docs/plans/face-moves-through-blends-plan-2026-12-06.md).
