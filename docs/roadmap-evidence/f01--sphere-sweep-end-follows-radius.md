---
row: F01
---

Up to a sphere from outside, the sweep now ends 0.55 radius past the sphere's centre wherever the sphere sits (from inside, 1.05 radius). The margin used to grow with the distance from the start, so a sphere at z = 40 put the end where a 10 mm post's corners leave the sphere again, and past about ten radii the sweep ran through the sphere and refused on every pin (`test/extrude-to-face-curved-surfaces.test.ts`, z = 40, 200 and 4000, PR #3142).
