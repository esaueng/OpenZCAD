---
row: F06
---

The mesh export check measures the mesh each file holds (#2926): OBJ, PLY and glTF on the per-face tessellation their Remus writers make (a cross-drilled radius-10 mm cylinder at 0.1 mm measures 1.407 mm, as its OBJ does, where the shared-edge mesh measured 0.093 mm), an STL beside a mesh reference tessellates its solids after scaling and placing them so float32 narrows once (a cube face at x = 2^24 + 1 mm placed back to the origin is written at 1 mm, not 0), and the triangle count follows the first format's own filters and precision (`test/mesh-check-written-mesh.test.ts`, `packages/kernel-adapter/src/mesh-written-precision.test.ts`).
