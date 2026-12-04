---
row: W01
---

Plan slice S1 (docs/plans/large-step-project-plan-2026-12-03.md): bodies in non-millimetre documents are meshed and their volume measured through a millimetre copy (`packages/kernel-adapter/src/millimetre-measurement.ts`), working around Remus scale dependence (esaueng/remus#2140). An exported M6 modelled-thread screw imported into a metre document drops from 1,584,946 to 91,646 display triangles (mm: 112,098), and into an inch document from 182,166 to exactly the mm count (`test/millimetre-measurement.test.ts`).
