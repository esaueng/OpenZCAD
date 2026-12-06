---
row: AS09
---

Slice 1: the tree solve and the "not solved" report share one ordered spanning forest (`assemblyJointForest`), which also records each loop joint's fundamental cycle, its anchor, physical versus ground-induced closure, and solve blocks grouped by shared moving joints and coupling groups. Saved and unsolved behavior is unchanged; `test/assembly-forest.test.ts` covers floating roots, multiple grounds, missing and stale ends, reversed joints, saved-order closing, repeated instances and block grouping, and checks 300 seeded random graphs against the previous union-find and traversal. The caller audit is recorded in `docs/plans/assembly-closed-loop-solving.md`.
