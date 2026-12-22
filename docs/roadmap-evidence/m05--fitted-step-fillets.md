---
row: M05
---

On the imported R10 pipe tee, selecting either fitted patch identifies
both patches as one fillet. The Inspector reports the measured radius and
its approximation bound. The original measurement remains the replay
expectation even when the displayed radius rounds to three decimals.

`test/imported-feature-model.test.ts` checks a change to R8 against a
freshly constructed tee, including replay of a restored project backup
in a new adapter. The exported STEP file reopens with an editable R8
fillet. Deleting that fillet or selecting the other patch on the original
restores the sharp tee's closed-form volume. The sharp STEP export reopens
as a valid solid.

`test/e2e/picked-step-feature-delete.spec.ts` picks the curved patch in the
viewport, opens Edit face, sets the radius to 8 mm, undoes that change and
deletes the fillet. It reads both STEP downloads and checks solid validity
and volume. `Inspector.test.tsx` verifies that Apply stays disabled for the
initial rounded value, including after the user restores that text.

If a later edge fillet or chamfer preserves a fitted band, Edit face follows
the picked patch's current reference back to the STEP import.
`faceProducerName.test.ts` distinguishes it from a new native blend and
rejects stale or ambiguous picks. The Inspector shows the carried face
editor only for a matching query. The model test also rounds the four arcs
inside the bore to R2, then removes the imported outer fillet and checks
that both inner patches and their volume change survive.

A radius edit replaces the outer patches. The editor can follow the new
faces when the construction journal accounts for every surviving face
and the resized band. With the bore round added before or after the
first resize, the model test changes R10 to R8, then R6, then removes
the outer band. An incomplete journal leaves the new patches unnamed.

The measured radius is 9.98752 mm. Rebuilding this fixture at exactly
10 mm would reduce the added material despite the increase in radius.
The volume check refuses that edit and preserves the original solid.
