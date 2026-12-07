---
row: D02
---

Parts lists and balloons list an assembly part pinned to another configuration row as its own row shows it, the table Assemble lists and exports (AS03, #2390): Draw has each part's row built while a sheet has a parts list or balloon (as Assemble does; the background row check then reads those rows from these builds rather than building them again), `sheetBom` reads them, and while a part's row is still being built its line says `checking` and the sheet does not export (#2805; `DrawingWorkspace.configuredParts.test.tsx`, `sheetParts.test.ts`).
