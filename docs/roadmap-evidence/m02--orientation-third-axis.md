---
row: M02
---

Uniform or rotated circular patterns and a third grid direction (schema v159,
up from v157; v158 is claimed by #2659; no kernel change). A circular `pattern` may store `orientation`:
`'rotated'`, like absent, turns each copy with the ring as before; `'uniform'`
moves each copy round the ring without turning it, translated by where the
ring's own placement carries an anchor: the centre of the bounding box of the
whole body or, for a feature pattern, of every repeated feature's tool at its
own place (with a repeated fillet's or chamfer's edges), one point for all the
features so a boss and its fillet move together. It works about a world axis
or a datum axis, for whole bodies and feature patterns; every uniform copy is
a rigid copy through the K05 copy-and-fuse path (no kernel entry point moves
copies round a ring without turning them), named and proven as any copy is,
and the full-turn pair-measure shortcut, which relies on the turn, is not used
for it. A grid `pattern` may store a third direction, `axis3` with `count3`
and `spacing3`, and optionally `spacingMode3: 'total'` (the layers share the
depth out, first to last). The first layer's copies keep their `c-r` labels
and order, so `skippedInstances` and every copy name stay as they were; layer
`k` (k ≥ 1) is labelled `c-r-k`. Removing the third direction ignores a
layer's skipped label with the usual advisory. The kernel's grid entry point is
two-directional, so a layered grid is the rigid copy build, and the
separated-row fusion shortcut is kept to two-direction grids. Refused by name:
an orientation on another kind or of an unknown value; a third direction on
another kind, a third count or spacing without its axis, an axis without its
count or spacing, a literal third count below 2, an unknown third spacing mode,
a third axis that is one of the other two (and, at build, one in the plane of a
free first direction); and below v159 by the content gate, a skipped `c-r-k`
label included. `clearData` takes `orientation` and the four third-direction
fields. UI (U11 pick-and-drag): Circular pattern's Options gain Copies
(Turned, Uniform); Grid pattern's gain a Third box (Then along: None, X, Y, Z;
Spacing: Between layers, Total depth; spacing or total and count), with a Z
arrow for the layer spacing, a count chip and a skip chip on every copy of
every layer. A History edit reopens with both and writes them back unchanged
(a stored `'rotated'` stays stored); choosing Turned or None clears them.
History reads "× 6 uniform" and "3 × 2 × 4". Evidence:
`test/pattern-orientation-third-axis.test.ts` (labels and arm matrices in
closed form; the document, clear, load and v159-gate refusals; on the pinned
kernel a 10 × 2 bar turned (bounding box ±25 square) or uniform (±25 × ±21)
round Z at 240 mm³, with per-copy names kept across a skip; a 20 × 4 pocket
repeated round a plate whose uniform copies keep all eight long walls facing
±Y and whose floors stand at (±30, 0) and (0, ±30), 6 up, at the closed-form
volume; a 2 × 2 × 2 stack of 10 mm cubes at 8 000 mm³ with `c-r-k` names; a
total depth of 40 over three layers; a `1-1` skip kept when the layers come and
go); `apps/web/src/lib/inPlace/tools.test.ts`, `edit.test.ts` and
`featureSummary.test.ts`; `test/e2e/pattern-orientation-third-axis.spec.ts`
(`@ci-smoke`), which gives a Grid pattern a Z direction, drags its layer
spacing, skips copy `1-1-1` by its chip, and sets a Circular pattern to
Uniform, each checked in the exported document and its History row through
undo, redo and reload. Remaining in M02: repeating the feature kinds a feature
pattern still refuses (revolves, sweeps, lofts, shells, drafts, threads,
sheet-metal and other features beyond holes, bosses, cuts, fillets, chamfers,
wraps and ribs), and a total-length choice on a grid's first two directions.
