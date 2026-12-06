---
row: M05
---

Resizing one wall of a stepped bore keeps its shoulder
([#2135](https://github.com/esaueng/OpenZCAD/issues/2135)): the wider cutter
runs past only an open mouth or a countersink and stops on a shoulder, a
pocket ceiling or a round, including the full-depth cut through a countersunk
mouth. The exact solid and its STEP export keep the shoulder plane, both wall
spans and the shoulder's lineage through Apply, a second resize, undo/redo,
reopen and STEP round trip (`test/stepped-bore-shoulder-resize.test.ts`).
Widenings within about 0.5 mm of the old wall refuse by name until Remus
accepts the coplanar cap
([#2790](https://github.com/esaueng/OpenZCAD/issues/2790)); a filleted
shoulder still keeps its old round
([#2785](https://github.com/esaueng/OpenZCAD/issues/2785)).
