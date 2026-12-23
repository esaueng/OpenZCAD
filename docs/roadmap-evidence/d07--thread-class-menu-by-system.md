---
row: D07
---

A tapped bore's diameter now offers only its thread's own system's classes in Thread class (ISO 965 4H–8H/4G–8G on a metric thread, UN 1B–3B on an inch one), so choosing 2B on an M6 tap no longer breaks a valid callout and disables PDF, SVG and DXF; a class of the other system already stored shows disabled and its broken message says "Class 2B does not apply to a metric thread; choose an ISO 965 class (4H–8H, 4G–8G) in Thread class." instead of telling the user to re-pick the target (#2168). Tests: `test/drawing-fits.test.ts` ("offers only the tapped thread's system's classes, and says so when one is not (#2168)") and `DrawingWorkspace.threadClass.test.tsx`.
