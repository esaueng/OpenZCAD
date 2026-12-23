---
row: D02
---

A countersunk hole's callout states a hole only where its cone opens onto
the bore it is placed on (#2842): a cone that narrows inside the hole's
radius, or with any of the body across the bore between where it opens and
that rim, breaks the callout instead of reading `THRU`, and the hole ends at
its farthest rim with no material across the bore between, so a separate
coaxial bore past material no longer makes it `THRU`. The material check is
the hole table's mesh test (#2824). Evidence:
`test/hole-callout-countersink-reach.test.ts`.
