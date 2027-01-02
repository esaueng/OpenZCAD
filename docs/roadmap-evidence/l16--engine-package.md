---
row: L16
state: Partial
---

Start gate met and slice A delivered 2027-01-02: OpenFEA’s mesher and solver are
one package pinned to a commit ([docs](docs/simulation-engine.md)), for tests
only so far. `test/simulation-engine.test.ts` meshes the bodies that the pinned
kernel writes and finds every face in its place, on every Remus update and merge
candidate. A beam in mm, cm, m and inches and a plate with a hole are within 3%
of theory. Next is slice B, material data.
