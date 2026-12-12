---
row: I02
---

STEP import reads product identifiers and colour names across whitespace and
comments, skips quoted and commented examples, and decodes doubled apostrophes.
Import naming stops at the first usable product. Full metadata scans skip
geometry after the last candidate keyword (`io-step.test.ts`).
