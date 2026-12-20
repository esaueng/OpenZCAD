---
row: D07
---

A feature control frame that references a datum whose symbol on the sheet
is broken now breaks too (`datum-broken`, #2257), naming the datum, and the
broken datum's message names the frames waiting on it, so a frame no longer
reads as resolved while exports wait on its datum. A datum on a sketch-cut
bore's rim follows the bore through a sketch position change by the rim's
lineage. Evidence: `test/drawing-datum-bore-lineage.test.ts`.
