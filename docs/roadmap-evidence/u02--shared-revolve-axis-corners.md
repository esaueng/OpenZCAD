---
row: U02
---

A new revolve below a full turn builds one vertex where a profile corner
meets its axis, and one edge where a profile side lies on it, instead of a
copy per ring with faces of no area between them, so holes and other cuts
that such bodies refused now build (a half turn of a square about its own
side takes a through hole). Schema v175 records the layout on the feature,
`axisCorners: 'shared'`, set by `commandFactories.revolveSketch` for the
Revolve tool, the assistant and agent API and the demos, on full turns and
profiles clear of the axis too, where both layouts are the same solid. A
revolve without the field keeps the earlier layout for good, since the
layout is part of the hashes by which saved features and measurements find
their faces; no edit gives a revolve another layout, and an unknown one is
refused by name. Evidence: `test/saved-revolve-axis-references.test.ts` (a
saved Thicken, hole and area with every hash and vertex pinned, through an
edit elsewhere, an angle edit, Undo and Redo and a duplicate; it passes
unchanged on the code before v175), `test/shared-revolve-axis-corners.test.ts`
(what sets and keeps the field, the v175 gate, vertices per corner, the
refused hole, cache keys), `geometryWorker.test.ts` and the half-turn case in
`test/e2e/in-place-revolve.spec.ts`. Sheet-metal bends and the full-turn
helpers still build the earlier layout.
