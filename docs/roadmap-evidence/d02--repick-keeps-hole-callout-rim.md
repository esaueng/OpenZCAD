---
row: D02
---

A re-picked hole callout keeps its counterbore or countersink rim (#2510):
the rim stays when the re-pick lands on the callout's own edge, and any other
re-pick is refused with the field named, so a callout never silently loses
its CBORE depth or CSK angle nor carries a rim onto another bore. Evidence:
`test/drawing-repick-format.test.ts` (#2510 cases) and
`apps/web/src/lib/statusRefusalSources.test.ts` (a re-pick refused).
