---
row: H02
---

Cold replay shares cylinder areas and resize volumes within one sync,
reuses the selected plane's measurement for the cylinder cap check and
decodes a junction's NURBS control net once for both lineage and the axial
prefix proof. On the synthetic 35-feature filleted union with ten boss
resizes, area calls fell from 194 to 99, volume calls from 28 to 19 and
NURBS surface reads from 108 to 64. Cold and edited warnings, topology,
measurements and mesh buffers matched the control at `bd0fecaa0`.
The [paired adapter benchmark](test/perf/cold-replay.test.ts) measures
fresh adapters with initialized WASM and a subsequent +2 mm end-face edit.
Journaled cylinder resizes still dominate this history.
