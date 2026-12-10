---
row: M03
---

2026-12-10 station handle after an upstream resize (#2286). A reopened Fillet's Mid R arrow stood on the edge as it was stored, because the station was placed between the stored witness's endpoints, which an upstream resize leaves behind. It now stands between the edge's drawn ends as the model has them, taken in the stored witness's direction, which is where the build measures the station; edge picks carry their drawn near end, and a rebuild that moves it re-places the arrow (`filletStationPoint`, `edgePickOf` and `refreshedEdgePicks` in `apps/web/src/lib/inPlace/blendEdgeRemap.ts`). Regressions in `apps/web/src/lib/inPlace/blendEdgeRemap.test.ts` and `apps/web/src/lib/inPlace/edit.test.ts`: a station stored at 62.5 % on a 10 mm edge, reopened after the edge grew to 16 mm and is drawn the other way, stands 10 mm from witness end 0, where a fresh pick of the same edge puts it.
