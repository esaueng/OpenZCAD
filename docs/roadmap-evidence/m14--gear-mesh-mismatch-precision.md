---
row: M14
---

Place gears now writes a module, pressure-angle or helix-angle mismatch with enough digits to tell the two values apart (#2292). The check refuses differences past a relative 1e-9, but the message rounded both values to six significant digits, so 20° against 20.000000021° read "20° and 20°". Values six digits already separate keep six; colliding ones take the fewest extra digits that differ. The tolerance is unchanged. Covered by refusals just past it and acceptances just inside it for both pressure angle and module, plus the helix message (`gear-mesh.test.ts`).
