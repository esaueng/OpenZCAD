---
row: D03
---

The section tool refuses an auxiliary, detail, section, isometric, custom or
exploded source at the press that starts the line, by the sheet validator's
source rule, with a status naming the view and why (`View A is an auxiliary
view; sections are cut only from a front, top or side view.`), instead of
drawing a preview that placement then refused with the sheet's internal ID;
the tool stays armed for a retry. A press on an edge the auxiliary tool
takes no longer pans a zoomed sheet (#2222; `drawing-section-source.test.ts`,
`DrawingWorkspace.test.tsx`).
