---
row: M04
---

Open circular sweeps retain their caps at a 100 km placement, while closed
hollow sweeps export an inner shell and recover their net volume on STEP
import. The adapter checks tangent-point overlap before accepting a rounded
line path (`test/exact-sweep-closed-paths.test.ts`,
`test/exact-sweep-round-corners.test.ts`). The same kernel update checks
mixed-radius boss replay through project insertion (`test/project-insert.test.ts`).
