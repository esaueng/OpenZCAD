---
row: K01
---

Shell and Fillet no longer refuse four valid or mis-explained cases on the
`d69ed9c` pin. A Shell's wall limit counts only the walls left standing, so an
open-top 84 x 56 x 30 tray takes a 16 mm floor (123,648 mm³, #2153;
`test/shell-open-face-wall-limit.test.ts`). A fillet along the slanted edge two
drafted walls share builds: the envelope guard certifies a loosely boxed plane,
cylinder or cone by its boundary instead of `tessellateFace`, which meshes the
untrimmed surface (#2116; `test/fillet-drafted-wall-edge.test.ts`,
`fillet-envelope.test.ts`). A refused Shell carries the cause its B-rep proves
(`shell-refusal-cause.ts`): openings that share an edge (#2239), a fillet
tangent to the opened face (#1630), or a wall that fills a round section,
named with the wall to stay under only after a wall just below it has been
built (#2240; `test/shell-refusal-causes.test.ts`). The first two remain Remus
limits; reproductions for those, the loose box and `tessellateFace` on an
obliquely trimmed cylinder band, and the unrelated 2 mm bore chamfer (#2241)
are in the PR.
