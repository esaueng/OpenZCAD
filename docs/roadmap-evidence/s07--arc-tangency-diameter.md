---
row: S07
---

Arc tangency and the diameter dimension (schema v161; v158 and v159 are claimed by
#2659 and #2669). Tangent now takes a line with a circle or an arc, or any two circles
or arcs, from the same rail slot, so the rail keeps its layout. The pick
sequence chooses the form from the sketch as it stands. A line and an arc
joined by a coincidence are tangent at that arc end (the fillet form).
Otherwise the line touches the arc's whole circle with no contact point: a
helper circle on the arc's centre carries its radius into the kernel's
`tangentLineCircle`. Two arcs joined end to end are tangent at the joint.
Other curve pairs (arc–arc, arc–circle, circle–circle) touch anywhere along
them through a helper contact point that lies on both curves and in line with
both centres: three equations for two parameters, so the relation adds
exactly one. A curve pair records `side` (`external`, centres rA + rB apart,
or `internal`, |rA − rB| apart), whichever is nearer the current geometry
(equal radii always touch from outside). The solve seeds that side, and a
read-back reports a result on the other side as unsatisfied, so applying it
never flips the sketch. Document validation refuses a point-free curve pair
with no side, a side on a line pair, and two lines. The pick refuses
concentric curves, ellipses and splines, two lines and a repeated pair by
name. The pinned GCS has no point-free curve-to-curve tangent and its
`tangentArcArc` holds one side only, so the existing primitives are composed
in the app. The diameter dimension is a radius dimension with `diameter`. Its
value is the diameter, a number or an expression, and the solver holds half of
it. D on a selected circle pins its current diameter (arcs keep the radius). A
radial label edits in the keypad's R/Ø notation, and switching R/Ø turns one
into the other on the same constraint id, so its label placement stays.
The field refuses a radial value of zero or less. Evidence:
`test/sketch-arc-tangency.test.ts` covers the pinned kernel against closed
form. A line moves to y = 5 tangent to a locked r = 5 arc without passing
through it, and arc–circle from outside lands at d = 5. Arcs from inside land
at d = 7, and two circles at d = rA + rB. Two locked circles touching inside
under an `external` relation are reported unsatisfied. The joined line–arc
and arc–arc forms are covered, along with the diameter holding r = 6 for Ø 12
and r = 5 for `20 / 2`, the refusals, and the v161 boundary.
`lib/sketch/constraints.test.ts`, `dimensionAnnotations.test.ts`,
`keypad.test.ts` and `edits.test.ts` cover the pick refusals, the arc's offer,
the Ø label across the centre and the radial entry round trip.
`test/e2e/sketch-arc-tangency.spec.ts` covers two circles made tangent from
the rail and undone in one step, and D pinning a diameter that is edited as Ø
and switched to R on the same constraint. `workspace-polish.spec.ts` now
expects the zero-radius refusal at the field. Remaining: drag-to-create
relations.
