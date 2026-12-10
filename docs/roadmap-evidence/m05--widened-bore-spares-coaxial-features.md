---
row: M05
---

Widening a bore wall no longer cuts on into coaxial features beyond its ends
([#2793](https://github.com/esaueng/OpenZCAD/issues/2793)): the material the
wider cutter would take is split exactly into its disconnected regions, and
every region lying along the axis wholly past the selected wall's region
(another plate's bore across a gap, the far wall across a groove) is spared by
stopping the cutter halfway across the empty gap before it. Two plates joined
by an outboard bracket keep the upper plate's Ø7.5 bore when the lower
countersunk Ø10.9 bore is widened across a 4 mm or 0.15 mm gap, and across a
0.1 mm gap shorter than a plain bore's overtravel, and a Ø14.5 widening
stops inside a 0.5 µm gap; a shortened cutter must meet exactly the
regions it does not spare, checked by splitting it into regions again. A grooved bore widens only the selected wall. Diameters, spans and exact volumes are checked
(`test/through-hole-widen-coaxial-reach.test.ts`).
