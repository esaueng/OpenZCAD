---
row: K05
---

Golden references (design T9, the replay half of step O1 in
[persistent-references.md](docs/design/persistent-references.md)): the parity
corpus rebuilds a committed set of saved projects on every kernel update and
fails, naming the project and the feature, when a stored face or edge
reference is lost or lands on other geometry
(`test/parity/golden-references.spec.ts`). It covers revolves that touch their
axis, a full revolve, a bracket, twin bosses with a sketch on one cap, a grid
pattern with a fillet and one with a datum on an instance's corner, a sphere
and boss seam, a wrapped cylinder and an imported STEP body; projects that
store lineage references are replayed again without them, and once more with
the repairs the rebuild proposes applied.
