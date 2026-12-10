---
row: M14
---

Gear schema guards (#2574): a document claiming an older schema is refused before normalization when a gear (v40), a bevel gear (v41), a worm or worm wheel (v42), or a double-enveloping worm (v44) or wheel (v45) appears in its nodes, its retained undo history, or a logged `feature.gear` command or gear patch, however the patch names its kind (`test/gear-schema.test.ts`).
