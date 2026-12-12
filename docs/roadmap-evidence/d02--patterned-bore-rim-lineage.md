---
row: D02
---

A dimension on a feature pattern's bore rim now follows the same bore through
a resize of its sketch circle: the pattern names each edge between two of the
faces it named (a copied bore's rims) by that pair, as a hole does, so a pick
in any view, a Detail included, and a Re-pick both store lineage instead of a
hash alone, while a skipped copy still breaks the dimension (#2164;
`drawing-detail-pattern-bore-lineage.test.ts`).
