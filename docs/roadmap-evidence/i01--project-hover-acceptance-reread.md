---
row: I01
---

The Project hover and click share one acceptance rule
(`projectionPickAccepted`): a linked pick lights only an edge with a verified
identity, and the hover demands the body's identities as the click does. A
document change or rebuild under a resting pointer re-reads the hover at that
point (`apps/web/src/lib/sketch/projectionPickEdges.test.ts`,
`test/e2e/sketch-reference-hover.spec.ts`).
