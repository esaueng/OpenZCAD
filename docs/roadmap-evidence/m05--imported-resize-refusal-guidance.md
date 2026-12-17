---
row: M05
---

Imported cylinder resize refusals name a way out that exists (issue #3309, phase 1): a refused resize of a wall an imported STEP or mesh file made says History has no size to change and points to the source file, while a wall a feature made keeps "change the size on the original shape in History". The pinned Remus causes on a STEP-imported pipe tee are each named: `wall_boundary_curve` (outer walls meeting along the saddle), `partial_reversed_wall` (the bores) and `wall_support_surface` (a wall stored as half faces); the face's source is read from the edit's stored face reference, so the drag, History's failing step, Diagnostics, Resume and the Save reproduction match all say the same. In the compact sheet the refused drag's line raises the sheet so its Why? and explanation are readable instead of cut off below the peek row. No geometry change. Regressions: `apps/web/src/lib/refusalSource.test.ts`, `apps/web/src/components/EditRefusal.test.tsx`.
