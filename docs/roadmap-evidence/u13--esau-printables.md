---
row: U13
---

The public model library includes six Esau Labs designs with the original photos, fit and print notes, a rotatable 3D view, and links to the original Printables listings. The library serves thirteen published STEP solids, including the LV-H128 filter mount, one-piece clothes pin and G5 Dome weather shield. Size links select the matching hammer holder or walking stick foot. Visitors can export STL or STEP and open independent local copies. The exact-kernel tests cover every size and the browser suite covers size selection, invalid links, exports and opening an imported solid in the editor (`test/public-models.test.ts`, `test/e2e/public-model-library.spec.ts`).

The Model library link on the start screen has a 44 px touch target. The phone test checks its hit area on both empty and populated shelves (`test/e2e/touch-targets.spec.ts`).

Each of the six pages links to the corresponding physical print at Esau Labs. The link carries only a published model slug and its selected size, opens in a new tab and stays hidden for invalid dimensions. Browser tests check all six destinations, size changes and invalid sizes.
