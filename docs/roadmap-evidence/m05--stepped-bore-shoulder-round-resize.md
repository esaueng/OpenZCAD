---
row: M05
---

Resizing a stepped bore whose shoulder corner is filleted keeps the round on
the new rim ([#2785](https://github.com/esaueng/OpenZCAD/issues/2785)): a
torus running inward from the bore wall onto a coaxial planar shoulder is
recognised alongside filleted mouths, set aside, the now-sharp stepped bore is
resized (keeping its shoulder plane), and the new shoulder rim is filleted at
the original radius, with no ledge left at the old round's top. A recess too
narrow to leave the round a shoulder is refused by name. The Ø10.9 recess with
an R0.6 shoulder round widens to Ø11, Ø12.5 and then Ø14 and narrows to Ø9,
also with a filleted mouth, and the outlet under the round widens without
touching it; shoulder plane, wall spans, torus radii and exact volumes are
checked (`test/stepped-bore-shoulder-fillet-resize.test.ts`).
