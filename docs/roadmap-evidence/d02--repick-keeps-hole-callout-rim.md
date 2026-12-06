---
row: D02
---

A re-picked hole callout keeps its counterbore or countersink rim (#2510):
the rim stays where it still makes that hole with the re-picked bore, and
otherwise the re-pick is refused with the field named, so a callout never
silently loses its CBORE depth or CSK angle. Evidence:
`test/drawing-repick-format.test.ts` (#2510 cases).
