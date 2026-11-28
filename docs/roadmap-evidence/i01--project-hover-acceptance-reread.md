---
row: I01
---

The Project hover and click share one acceptance rule
(`projectionPickAccepted`): a linked pick lights only when every edge it adds
has a verified identity the exact build can re-find at the sketch's place in
the history — on a body the build lists for that sketch
(`derived.sketchProjectionBodies`, absent for a sketch it did not reach) and
made no later than the sketch; a persisted session written before that list
existed replays instead of restoring without it. The hover demands a missing identity as the
click does, and a document change or rebuild under a resting pointer re-reads
the hover at the newest pointer position
(`apps/web/src/lib/sketch/projectionPickEdges.test.ts`,
`test/sketch-reference-eligibility.test.ts`,
`test/kernel-session-snapshot.test.ts`,
`test/e2e/sketch-reference-hover.spec.ts`,
`test/e2e/sketch-reference-eligibility.spec.ts`).
