---
row: D02
---

Part of #2840: guards an exploded view, and any view on a sheet with a parts list or balloon, against drawing an assembly part pinned to another configuration in a different configuration from the assembly. Such a view counts as drawing a pinned part if it draws the part's own body or any body made from it. The sheet then says "<view>: <part> shows <row> in the assembly; this view draws <row>." and its export is held.

- It then says to set the view's Configuration (or that of the view it takes its configuration from) by hand, to split the view, or that an exploded view draws the active configuration only. No row is offered: an offer returns once a row's buildable bodies can be known (#2856).
- A kept drawing of an out-of-date sheet that draws any such body is held until Update; a failed feature or deleted body that withholds the Update is said first.
- The guard holds more sheets than a reading of which body each row shows would, by design. A plain view on a sheet with neither keeps drawing its configuration unsaid. No schema change (`viewPartRows.test.ts`, `DrawingWorkspace.pinnedRows.test.tsx`).
