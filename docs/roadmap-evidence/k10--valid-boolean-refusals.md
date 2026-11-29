---
row: K10
---

Exact Subtracts of valid geometry (#2333, #2075, #2161, #2175) on the
`2026.1.173` pin. All four refuse in the kernel itself, so none builds here;
what changes is what the app says and one wrong body it no longer accepts. A
refused boolean now records a typed cause where its own operands establish
one, in place of "an approximate result was declined; repositioning the
overlap sometimes clears it": `creates_sealed_cavity` where the kernel's
containment classifier places the tool wholly inside the target and no
sampled point of the tool reaches the target's boundary (the r 1.8 torus in
the r 3 one, a sphere in a sphere); `coincident_curved_faces` where the
kernel's analytic records put a cylindrical face of each operand on one
cylinder and points of one lie on the other's boundary (the R4 cutter on the
capsule's R4 cap); `freeform_face_crossed` where a spline face holds a point
strictly inside the other operand and one strictly outside it (the bore
breaking out through the spline wall). The side-opening groove across a
blind bore keeps the category sentence: no cause is established for it and
none is stated. A stored extrude cut no longer refuses as "could not measure
extrusion overlap" when the kernel declines the overlap measure: the cut
runs and the overlap is read from its result, which builds the R4 cutter on
an R3.999 cap (refused before as an intersection and as a union, exact as a
subtraction) and lets the spline breakout refuse as the boolean it is. A cut
whose result holds material outside its target is refused as
`cut_gained_material`: with the blind bore turned 90° about its own axis the
kernel reports the groove cut built, closed and valid, with the bore above
the groove filled back in (187,159.389 mm³ for a 186,437.824 mm³ body). A
result with a point past its target's bounding box is refused on that alone,
whatever the volumes say; inside the box the material is searched for off
the target's faces nearest the tool, at the cut's size and the part's, on
every cut: a removal equal to the measured overlap does not skip the search,
since a result can gain in one place what it lost in another.
`test/valid-boolean-refusals.test.ts` pins each issue's fixture through the
document with its typed record and sentence, and the controls and
neighbours that build at closed-form volume, bounds, a closed mesh and a
STEP round trip;
`packages/kernel-adapter/src/valid-boolean-refusals.test.ts` pins the kernel
outcomes with the body each should build, so a pin that builds one fails
there. Kernel causes, for the Remus follow-up: two untouched toroidal faces
discarded as degenerate slivers; `wire_builder` dropping an incomplete loop
on a cylinder cut by several section curves (the groove, and the bore
through the spline wall); a same-domain cylinder pair kept twice.
