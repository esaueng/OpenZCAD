---
row: AS03
---

A hole-matched standard part pinned to another configuration row is counted from that row's own build: a configuration row's preview build now carries the standard parts it placed (`GeometryReadyState.standardParts`), and the row document takes them in place of the active row's, so the BOM lists one per bore at the row's matched length, and a row that placed none leaves the part Missing rather than borrow the active row's lengths (#2807; `test/standard-parts-bom.test.ts`, `configurationRowGeometry.test.ts`).
