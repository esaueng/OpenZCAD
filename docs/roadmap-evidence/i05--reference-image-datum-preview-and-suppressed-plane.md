---
row: I05
---

A reference image on an offset datum now moves with the Plane card's distance-only Offset preview and the plane's drag pin, from the same temporary frame as the plane ghost; Cancel puts it back and Apply keeps it where the preview showed it (#2342). An image whose datum is suppressed, rolled back or deleted keeps that datum named in its card's Plane selector with its state (for example "Plane 1 (suppressed)") instead of showing Top (XY), so choosing Top (XY) repairs it in one step, and its Objects row flags the unavailable plane apart from the hide/show eye (#2343). Tests: `apps/web/src/lib/referenceImageDisplay.test.ts`, `ReferenceImageForm.test.tsx`, `ObjectsPanel.images.test.tsx` and two `reference-images.spec.ts` browser cases.
