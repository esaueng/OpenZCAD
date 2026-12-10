---
row: M05
---

Widening one wall of a bore stops at a bead, a conical step down or a
shoulder round at its end
([#2794](https://github.com/esaueng/OpenZCAD/issues/2794)): an end is also
held when the face across its rim is a coaxial cone or torus that turns in
from the rim and lies wholly inside the wall's radius and past its end, so
the cutter stops exactly at that rim and the full-depth fallback no longer
widens the whole hole. The new wall's diameter and span, every other face
and the exact volume are checked for a bead (both walls), a conical step and
a rounded shoulder, including rims split into arcs, a coaxial collar past
the open mouth that stays uncut, and shallow steps on a 4 m bore, while a
groove keeps the previous cut (`test/bore-wall-end-feature-resize.test.ts`). The rounded shoulder still
keeps its old round below a ledge
([#2785](https://github.com/esaueng/OpenZCAD/issues/2785)).
