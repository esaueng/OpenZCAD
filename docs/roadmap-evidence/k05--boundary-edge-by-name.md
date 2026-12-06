---
row: K05
---

A stored boundary-edge reference resolves by its self-qualified name when no
edge carries its exact publisher, so a fillet picked on a direct-edited body
survives an edit placed before it, or the deletion or reorder of the edit that
published the name; two edges carrying one name still refuse (ADR-013,
2026-12-06 amendment; `topology-lineage.test.ts`,
`test/offset-before-blends.test.ts`). Remaining: an edge an operation named is
still renamed by the first direct edit that changes it (A1 in
[face moves through blends](docs/plans/face-moves-through-blends-plan-2026-12-06.md)).
