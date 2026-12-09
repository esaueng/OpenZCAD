---
row: D02
---

A hole table lists both bores of one hole stacked on an axis (#2824): two
holes read from their geometry (a modeled thread's crests and roots) whose
spans along the view are apart keep a row each even where they take one
hole's callout, so a tap and its turned copy joined on one axis, with
material between them, are no longer one row. Pieces of one bore, and named
bore pieces, still list once. Evidence: `test/hole-tables.test.ts` (#2824
cases).
