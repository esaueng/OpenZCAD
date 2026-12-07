---
row: D02
---

Part of #2840 (PR 2 of 3): a pinned part drawn from its own configuration in a view (exploded, or on a sheet with a parts list or balloon) now carries the dimensions, notes, balloon leaders, marks, hole callouts, hole-table rows and cosmetic threads on it, each read from the same configuration build as its outlines. The export is then released for it. Hole callouts are read by body (`viewHoleCallouts`), so a part's bore in a view of the active configuration takes its own configuration's size, depth and thread. A view records the one build of each part's configuration it was drawn from, and is drawn again when that configuration answers anew, so its outlines and its measurements never come from different builds, on screen or in an export.

- Still held, with the guard's notice: a note on the paper (in no view) that names the part's body; a part whose configuration's hole callouts cannot be read; a threaded part in an exploded view, whose threads are drawn where the body was modelled. Section views and kept drawings stay held (PR 3), and the PR 1 fallbacks (an uncertain body, a configuration that does not show the part, a jointed part in an exploded view) are unchanged.
- No schema change; stored edge references are unchanged, so existing annotations on an affected part are marked lost the first time the sheet is drawn from the part's configuration (`configured-part-annotations.test.ts`, `viewPartRows.test.ts`, `DrawingWorkspace.pinnedRows.test.tsx`).
