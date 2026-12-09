---
row: F06
---

The mesh export check measures each tessellation's corners at the precision the selected format writes (#2858): float32 for binary STL, PLY, glTF and a multi-solid ASCII STL, six decimals for OBJ and 3MF, rounded half to even as Remus writes them (a 3MF also at every digit, the worse kept), every digit for a one-solid ASCII STL, and the coarsest of a package's formats. The tilted plate at (250000, −180000, 90000) mm checked in centimetres at 0.005 mm measures about 0.000005 mm for 3MF and OBJ, within the limit, where binary STL's float32 corners measure 0.0083 mm (`test/mesh-check-assembly-placement.test.ts`, `packages/kernel-adapter/src/mesh-written-precision.test.ts`).
