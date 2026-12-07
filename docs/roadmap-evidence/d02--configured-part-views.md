---
row: D02
---

Part of #2840: guards an exploded view, and any view on a sheet with a parts list or balloon, against drawing an assembly part pinned to another configuration in a different configuration from the assembly. Such a view counts as drawing a pinned part if it draws the part's own body or any body made from it. The sheet then says "<view>: <part> shows <row> in the assembly; this view draws <row>." and its export is held.
- When the pinned parts drawn by a base view and the views made from it name one row, and each is drawn as its own body, the sheet offers "Draw this view in <row>", which sets the view's own Configuration. Otherwise it says to split the view or to set its Configuration by hand. Exploded views get no offer.
- A kept drawing of an out-of-date sheet that draws any such body is held until Update.
- The guard holds more sheets than a reading of which body each row shows would, by design. A plain view on a sheet with neither keeps drawing its configuration unsaid. No schema change (`viewPartRows.test.ts`, `DrawingWorkspace.pinnedRows.test.tsx`).
