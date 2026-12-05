---
row: F01
---

Start-plane and curved to-face slice. Schema v172 adds `startPlane` to an
extrude: a datum plane by reference, or a planar face named by verified
lineage (the to-face target's shape). The extrusion starts there instead of at
the sketch plane, and every extent (blind, symmetric, two-sided, to-face,
up-to-next, draft) is measured from it as from a start offset. Each rebuild
re-finds the plane at the extrude's history position (`resolvePlaneRefAtHistory`)
and turns it into the start offset it stands for, so the start follows the plane
when it moves and nothing derived is stored. A plane that no longer resolves
refuses as "Start plane is unresolved:", and one that is not parallel to the
sketch refuses as "Start plane is not parallel to the sketch:". A start plane
beside a start offset, through all, or a malformed plane is refused at entry. A
feature pattern refuses to repeat it by name. Absent starts on the sketch plane
byte for byte, and `assertExtrudeStartPlaneSchema` refuses the field below v172.
The Extrude bar offers a Start row (Sketch plane, each earlier datum plane, or
Face… with a viewport pick), its handles stand on the start plane, a typed start
offset replaces the plane, and the History row reads "10 mm · starts at a datum
plane". To-face now also reaches a cone, sphere or torus face on the cylinder's
exact path, with no stored field or schema change. The build reads the face's
exact surface, sweeps from the start plane, and keeps the near regions of an exact
boolean against a solid that surface bounds (a sphere with its poles along the
extrusion, a cone or torus with its seam turned away from the profile). An offset
from the face moves the sphere's radius, the torus's tube or the cone's apex
toward the start. A profile the face does not cover, and a split the exact kernel
cannot make (a cone's apex over the profile), refuse by name and never build
partly. A B-spline (or any other) face reads as unresolved by type. Regression
evidence: `test/extrude-start-plane.test.ts` (a datum start offsets the solid
exactly, the start follows a moved datum and a lifted block face, a to-face span
from the start plane, tilted and unresolved refusals, entry refusals, a v171
document refused by the gate, edit round trip and undo, `extrudeStartPlaneInfo` and the History row),
`test/extrude-to-face-curved-surfaces.test.ts` (a 10 mm square up to a radius-10
sphere against its closed-form volume, an exact closed-form surface area, an
offset, from inside, a moved sphere followed, a 45° cone with an offset in closed
form, a torus against a quadrature oracle, passes-by and apex refusals, a deleted
sphere unresolved, a planar face refused by type), `ExtrudeCommand.test.tsx` and
the `@ci-smoke` case in `test/e2e/extrude-start-plane.spec.ts` (start at a datum
plane, sphere face picked in the viewport, 1589.0, undo). Remaining: to-face on a
B-spline face (Remus `splitBySheet` qualifies one cylindrical sheet only), a cone
whose apex lies over the profile, and repeating a start-plane extrude in a feature
pattern.
