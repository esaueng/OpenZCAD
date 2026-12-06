---
row: M05
---

Resizing one wall of a stepped bore keeps its shoulder
([#2135](https://github.com/esaueng/OpenZCAD/issues/2135)): the wider cutter
overtravels only an exposed exit and stops on an internal step, including the
full-depth cut through a countersunk mouth, so the exact solid and its STEP
export keep the shoulder plane and both wall spans through Apply, a second
resize, undo/redo, reopen and STEP round trip
(`test/stepped-bore-shoulder-resize.test.ts`). A filleted shoulder still keeps
its old round ([#2785](https://github.com/esaueng/OpenZCAD/issues/2785)).
