---
row: S07
---

Drag-to-create relations. A single selected entity dragged by one of its own
points (a line or arc end, a circle, ellipse or point centre, or a line's
midpoint) and released on another entity's snap keeps that relationship in
the same edit and undo step as the move: on another point it is coincident,
on a line's midpoint it is held there (midpoint), and on a curve it is held
on it (point on curve). A new drag-only curve snap offers any point along a
line segment, circle or arc once no point snap took the pointer, and a
circle's quadrant also means point on curve. A line dragged by its midpoint
onto a point holds that point at its midpoint. While the drag is held the
snap hint names the relation ("Endpoint · coincident") and the glyph is
ringed, which still shows with snap hints off. The added relation's glyph is
shown like an inferred relation's (S08 `alsoShownConstraintIds`). Escape
mid-drag adds nothing. A relation the sketch already states is not added
again, a relation the solver finds redundant is dropped by the same settling
an inferred relation gets (`settleOptionalRelations`), and a relation the
solve cannot keep is named and left out while the move still lands. Shift
and Geometry snaps off release with no snap and no relation. Drag relations
do not follow the Auto-constrain setting, which governs what a drawing
commit infers: a drop on a snap is an explicit gesture. The S05
multi-selection drag relates nothing, because its snap is measured from one
member and a relation from that member alone would be arbitrary. A press
between an entity's points, a rectangle, polygon or text, an arc's midpoint,
the origin and an intersection relate nothing. No schema change. Evidence:
`test/sketch-drag-relations.test.ts` (on the pinned kernel a joined end, a
held midpoint, a point on a circle and a point at a dragged line's midpoint
solve where the drop put them, with one undo taking the move and relation
together, no duplicate of a stated relation, a redundant relation dropped
with the move kept, and an unkept relation named), `lib/sketch/dragRelations.test.ts`
(grab points, relation per snap, refusals, the curve snap, stated-relation
detection) and `test/e2e/sketch-drag-relations.spec.ts` ("a line end dropped
on another end is joined to it in one undoable edit", with the preview,
Escape and undo, and "a line end dropped between another line's points is
held on it"). Whole-entity symmetry (lines, circles and arcs) was already
delivered in #1902. Remaining: drag relations for a multi-selection,
intersection and origin drops, and drag-to-tangent.
