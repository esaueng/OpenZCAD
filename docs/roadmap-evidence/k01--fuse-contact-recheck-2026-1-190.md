---
row: K01
---

Rechecked retirement of `fuseAllMergingFaceContacts` on Remus 2026.1.190
(`a0640f4`). The pin contains the [Remus #1742 fix](https://github.com/esaueng/remus/pull/1770)
(`9f8a47d`). Direct pairwise `fuse` and `fuseAll` match the closed-form
lens volume and give closed, consistently oriented meshes for all ten
overlap cases. The gate stays. With contact repair bypassed, direct
`fuseAll` still leaves the two coaxial cylinders at z = 10⁷ mm and
5 × 10⁻⁸ mm apart in separate shells. The adapter refuses with
`boolean/invalid_topology/union_not_solid`. With repair, the union gives one
three-face solid with the expected volume and both outer caps' lineage.
Starting a direct pairwise fold with the outer two of three such cylinders
gives the expected volume and a closed mesh, but leaves three cylindrical
wall faces where the gate gives one. Both limits are pinned in
`test/touching-cylinder-union.test.ts`. All current outcomes in
`test/qa-2026-11-14-p1.test.ts` still pass, including the typed split and
pocket-floor refusals.
