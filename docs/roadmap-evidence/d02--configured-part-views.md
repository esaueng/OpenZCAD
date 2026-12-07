---
row: D02
---

Part of #2840: a view that draws an assembly part pinned to another configuration in a different configuration from the assembly is named on the sheet: "<view>: <part> shows <row> in the assembly; this view draws <row>." This applies to an exploded view, and to any view on a sheet with a parts list or balloon. The sheet's export is held with that reason. When the pinned parts the view draws agree on one row, the sheet offers "Draw this view in <row>", which sets the view's own Configuration. Pinned parts that name different rows are told to split the view, and an exploded view, which draws the active configuration only, gets no offer. A plain view on a sheet with neither keeps drawing its configuration unsaid. No schema change (`viewPartRows.test.ts`, `DrawingWorkspace.pinnedRows.test.tsx`).
