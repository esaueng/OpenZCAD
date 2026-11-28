---
row: I01
---

The Project hover and click share one acceptance rule
(`projectionPickAccepted`): a linked pick lights only when every edge it adds
has a verified identity made no later than the sketch, the hover demands a
missing identity as the click does, and a document change or rebuild under a
resting pointer re-reads the hover at the newest pointer position
(`apps/web/src/lib/sketch/projectionPickEdges.test.ts`,
`test/e2e/sketch-reference-hover.spec.ts`,
`test/e2e/sketch-reference-eligibility.spec.ts`).
