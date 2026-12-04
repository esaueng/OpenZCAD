---
row: I03
---

The NURBS import (`boolean-on-nurbs-import`) still refuses stored-unit conversion, now on its B-spline face comparison instead of volume: volumes in non-millimetre documents are the millimetre reading scaled (W01 slice S1, `packages/kernel-adapter/src/millimetre-measurement.ts`), so the totals agree and the oracle reaches the face-by-face check, where the scaled source and converted faces lie about 1 mm apart at sampled points (esaueng/remus#2140). Pin updated in `test/parity/unit-conversion.spec.ts`.
