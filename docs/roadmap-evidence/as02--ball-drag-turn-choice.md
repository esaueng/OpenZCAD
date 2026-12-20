---
row: AS02
---

A ball joint's details choose which turn a viewport drag sets (Turn Z, Y or X; a view choice, never saved), the hint and the drag chip name it, and the drag measures it about that turn's current world axis with the other two held, for the part, its rigid followers and a parent hanging from a fixed child (#2379). Tests: solver-checked axes for every turn in both directions, including a pose near a 90° Y turn (`test/assembly-kinematics.test.ts`, "drags the ball turn chosen for it about that turn’s current axis (#2379)"), pointer drags of Turn Y and Turn X on the wrist, its follower and the reversed bracket (`apps/web/src/lib/assembly/assemblyDrag.test.ts`, "drags a ball’s chosen Turn Y or Turn X and holds the other turns"), and the panel choice (`apps/web/src/components/assembly/AssemblyPanel.test.tsx`, "chooses which of a ball’s turns a drag in the view sets (#2379)").
