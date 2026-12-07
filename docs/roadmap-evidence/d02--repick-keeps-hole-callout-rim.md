---
row: D02
---

A re-picked hole callout no longer silently loses its counterbore or
countersink rim (part of #2510): the rim stays when the re-pick lands on the
callout's own edge, proven by body, hash and lineage (Counterbore Hole
features), and any other re-pick, including one onto an edge the model gives
no lineage (sketch-cut counterbores, Countersink Hole features), is refused
with the field named. Evidence: `test/drawing-repick-format.test.ts` (#2510
cases) and `apps/web/src/lib/statusRefusalSources.test.ts` (a re-pick
refused).
