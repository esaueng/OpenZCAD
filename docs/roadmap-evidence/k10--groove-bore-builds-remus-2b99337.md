---
row: K10
---

Remus 2b99337 (esaueng/remus#2173) builds the #2075 side-opening groove
across a blind bore that every earlier pin refused or got wrong: at y = 5 and
5.5, with the bore turned about its axis, in stock 2,100 mm wide, and as an
Intersect. Each body is held to its closed-form volume, a closed mesh exactly
filling its bounds, and the material at 6,000 lattice points through the bore
and the groove (`packages/kernel-adapter/src/valid-boolean-refusals.test.ts`),
and through the document to its bounds and a STEP round trip as one plain
solid (`test/valid-boolean-refusals.test.ts`). The groove's wall comes out as
two faces of its one cylinder, 12 faces where the crossing inside the block
has 11. The r=14 severing cut now builds exactly in two pieces at its closed
form (`exact-boolean-refusal.test.ts`).
