---
row: D07
---

Feature control frames attached to one dimension no longer overdraw: the
first keeps its place under the dimension's text and each later one, in
sheet order, stacks directly beneath the one above it, sharing its border
and aligned with the text, on the sheet, in the placement preview and in
SVG, PDF and DXF (#2237; `drawing-gdt.test.ts`).
