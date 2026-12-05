---
row: I01
---

Delivered: ellipse and B-spline edge projection and curved-face outline
(silhouette) projection (schema v169; built on v167, with v168 claimed by #2728). The topology publishes
an `ELLIPSE` edge's principal axes (proven against its own samples) and a
`BSPLINE_CURVE` edge's exact NURBS and span (only for curves of at most 64
control points, so large imports do not grow), and a sphere face's exact
centre. Both the browser pick and the exact build feed the same pure module:
an ellipse edge projects to the exact ellipse (its projected semi-axes are
conjugate semi-diameters whose principal axes come in closed form), or to a
circle or arc when it projects round, and is refused by name edge-on. A
B-spline edge projects exactly to a control spline when it is non-rational,
degree 2 or 3, clamped and uniformly knotted over its whole domain; any
other B-spline becomes a fit spline through samples of its exact projection
(8, 16, 32 or 64 points), stored with a `projection.approximation` label
whose `tolerance` is 0.001 document units and whose `maxDeviation` is the
sampled two-way maximum, accepted only at half the tolerance or less; one
that cannot meet it is refused by name. Remus's
`projectCurvesOntoSketchPlane` is the oracle for the ellipse case; it cannot
serve the pick, which must decide synchronously in the browser. A picked
cylinder, cone or sphere face now projects its outline along the sketch
normal instead of its boundary: a cylinder's two generator lines at ±r
across its height (its circle, or arc for a partial wall, when its axis is
along the normal), a cone's two tangent generator lines (refused by name
when the normal lies inside its half-angle, where its rims are the outline),
and a sphere's circle of radius r, clipped to the arc or arcs within a cap
(one full boundary circle; which cap from its exact area, or its mesh for a
hemisphere or a patch of a split sphere) or a zone between two
parallel full circles; a cone closing at its apex reads its one rim and
the apex. Seams, including the
join between a sphere's patches, do not bound an outline: a sphere is traced
over the patches seams join it to (a sphere sliced by a slab is its zone;
the two caps left by cutting a band away each trace their own arc). A face bounded
by anything other than its rims and straight sides (split sides must
together run its whole height, rims at two heights must cover the same
angles), any other sphere patch, and torus and B-spline faces are refused
by name. Rational B-splines and B-splines above degree 3 are
refused rather than fitted, since sampling cannot vouch for their fit. Outline objects store a `faceReference` source
with a `silhouettePart` (0 or 1 by a canonical side rule) and follow the
existing linked contract: re-found by verified lineage only, re-traced each
rebuild, moved and written back, broken by name with the last valid geometry
kept. `projection` may now sit on `spline` objects; older clients refuse
v169 content by name. Extrusions publish no lineage for ellipse or B-spline
profile edges yet, so those edges project unlinked; Boolean edges (an
ellipse where a tilted cut meets a cylinder) stay linked. Evidence:
`test/sketch-projection-curves.test.ts` (45°-tilted circle and ellipse to
axes r and r·cos 45°, tilts about either axis, axis swap, round ellipse to a
circle, edge-on refusal, elliptical arc ends either way round, exact control
spline, labelled fit checked by brute-force distance, rational quarter
circle on its radius, cylinder lines at ±r, cylinder along its axis as its
circle, tilted cylinder, partial cylinder keeping one line or a quarter arc,
cone tangent lines and half-angle refusal, sphere circle of radius r and a
dome's half circle, refusals), `test/sketch-projection-curves-exact.test.ts`
(the Remus ellipse oracle, browser and build reading one B-spline alike, a
linked Boolean ellipse following r 3→4 and breaking when the cut is deleted,
control and fit spline edges of extrusions, cylinder outline lines at ±r
following r 3→4.5 and breaking on delete, cylinder along its axis as a
circle, sphere circle of radius r from two sides, v169 round trip and older
version refusal), `apps/web/src/lib/sketch/projectionOutline.test.ts` (the pick, hover acceptance, identity wait and unlinked copy of an outline) and
`test/e2e/sketch-outline-projection.spec.ts`. Remaining:
torus and B-spline face outlines (a labelled spline approximation), other
sphere patches (blend corners), publishing face references on seam edges so
shared-hash bands can be traced (a sphere region whose patch hash another
face shares is refused by name today), fitting rational or above-degree-3
B-splines, lineage for extruded ellipse and spline profile edges, offsetting
a body edge chain into a sketch, and trim, offset, mirror and pattern of
splines and ellipses.
