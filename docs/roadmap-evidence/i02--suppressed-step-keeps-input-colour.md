---
row: I02
---

A suppressed step keeps its input's colour (#2206): the result body of a manually suppressed step that replaces its input (a Solid offset, fillet, hole and the like) shows the input's geometry, and now also its chosen colour, an unmarked pre-G2 colour included, when it has none of its own; a colour chosen on that result body still wins. The viewport, STEP export, frozen share and project insert read the one rule (`passThroughChosenBodyColor`). Evidence: `step-export-pass-through-color.test.ts` (STEP `COLOUR_RGB` and display colour after suppressing a Solid offset on a legacy-coloured body, which wrote the default `#a2a6ae` before) and `body-consumption.test.ts` (chained suppression, an own chosen colour, a rollback pause).
