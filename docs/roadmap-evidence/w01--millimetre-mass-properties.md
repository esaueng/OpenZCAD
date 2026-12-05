---
row: W01
---

Large STEP follow-up to S1 (docs/plans/large-step-project-plan-2026-12-03.md): the Inspector's on-demand mass properties and Draw's mass readout now integrate a non-millimetre body through the same millimetre copy (`documentMassProperties` and `documentMassAndVolume` in `packages/kernel-adapter/src/millimetre-measurement.ts`) and scale each field back by its length dimension: centre of mass by s, inertia and principal moments by s⁵, volume by s³, with the principal axes unchanged. In inch and metre documents, an exported M6 modelled-thread nut (54 faces) now reads the millimetre values to within 1e-9, against about 2e-8 (inertia) and 4e-8 (volume) before. Draw's volume read falls from about 190 ms to 12 ms. `massProperties` itself takes the same time at every scale on this nut and on an M6 screw (`test/millimetre-measurement.test.ts`).
