# Assemblies: components, joints, actuation and animation

Owner rows: [AS01](../../ROADMAP.md#as01), [AS02](../../ROADMAP.md#as02),
[AS03](../../ROADMAP.md#as03), [AS06](../../ROADMAP.md#as06),
[AS07](../../ROADMAP.md#as07), with
[AS08](../../ROADMAP.md#as08) and [AS09](../../ROADMAP.md#as09) following.
ROADMAP.md owns status; this document owns the contract.

## Goal

Make a mechanism — a pair of scissors, a hinge, a slide — from bodies already
in the document, move it by hand within its joints, and play it back on a
loop. Keep it simple: four concepts, no constraint stacks, no solver for the
common case.

## What other tools share

Onshape, Fusion, SolidWorks and FreeCAD 1.x share a small core: instances of
parts, one grounded part, a joint defined by **two frames picked on
geometry** (a circular edge snaps to its centre and axis), a short list of
joint types, optional limits, a drag that respects the joints, and "Animate"
on one joint. Patterns we copy: one joint per pair (not stacks of primitive
mates, which over-constrain), limits double as the animation range, loop and
back-and-forth modes, a rest/named position. Pitfalls we avoid: drag poses
turning into history (Fusion's Capture Position), modal one-joint-only
animation (Onshape), the body/component split (Fusion), invisible grounding
(early FreeCAD).

## Decisions

1. **A component references a body in the same document.** Most people model
   both blades in one part. The reference follows the body through features
   that remake it (`assemblyComponentBodies`, the same lineage Objects folders
   use). Inserting from another project copies its bodies; no live link.
2. **The modelled position is the starting pose.** A component's placement
   starts at the identity, so it shows where it was drawn. A joint created
   between frames that already coincide is **as-built**: nothing moves and the
   current pose is value 0.
3. **Moving a part never rebuilds.** Poses are rigid transforms applied as
   object matrices; geometry is built once per body.
4. **Tree kinematics first.** `pose(child) = pose(parent) · F_parent ·
M(values) · F_child⁻¹` over a spanning forest built in joint order from the
   grounded components. Exact and deterministic. A joint that would close a
   loop is saved and reported as "not solved" (AS09 adds loop solving).
5. **Poses are saved but are not modelling history.** Joint values persist in
   the document; one drag is one undo step. Playback and the joint tool's
   preview are transient and never write the document.
6. **Assemble is a workspace mode** beside View, Tweak, Build and Drawing.
   Shapes are still edited in Build.

## Saved content (schema v54)

`ProjectDocument.assembly?: AssemblySet` — absent means no assembly; a
rebuild never reads it.

| Field        | Contents                                                                               |
| ------------ | -------------------------------------------------------------------------------------- |
| `components` | id, name, `bodyId`, `grounded`, `placement` (translation mm + unit quaternion)         |
| `joints`     | id, name, kind, parent/child end (component, frame, picked source), `values`, `limits` |
| `positions`  | named sets of joint values                                                             |
| `studies`    | name, `durationS`, playback mode, tracks of keys (`t` s, value, linear/ease)           |

Joint kinds and their values, all in the parent frame:

| Kind        | Values              | Motion                       |
| ----------- | ------------------- | ---------------------------- |
| rigid       | —                   | none                         |
| revolute    | angle °             | turn about Z                 |
| slider      | length mm           | slide along Z                |
| cylindrical | angle °, length mm  | turn about and slide along Z |
| ball        | three angles °      | turn about Z, then Y, then X |
| planar      | x mm, y mm, angle ° | slide in XY, turn about Z    |

Frames are right-handed, stored as origin + Z + X in the component's modelled
coordinates; validation requires unit axes and perpendicularity within
`1e-6`. Values are clamped into their limits on every write.

### Shared-source instances (AS01, schema v166)

Each component ID identifies one occurrence. Several occurrences can name the
same local body ID and follow its lineage together. This slice supports shared
sources that follow the active configuration. Each occurrence keeps its own
placement, grounding and name. Add another instance starts a free occurrence
at the modelled pose, and the Parts list can activate it and set its
translation. The joint tool can limit its next geometry pick to one occurrence,
including when the source's instances overlap.

A source that stops resolving leaves the saved occurrences, placements and
joints intact. The Parts and Joints lists mark affected entries stale and the
viewport omits those joints from the solve. When the source resolves again the
same occurrences and joints resume. File exporters and exploded drawing views
that would collapse several instances into a single body refuse those
instances by name. Inserting another project still makes a local copy.

### Couplings (schema v56)

`assembly.couplings?: AssemblyCoupling[]` — absent means none, so a v54
assembly reads unchanged. A coupling ties two joint values with one linear
relation:

```
driven = ratio × driver + offset
```

| Field              | Contents                                                       |
| ------------------ | -------------------------------------------------------------- |
| `driver`, `driven` | a joint id and the index of one of its free values             |
| `ratio`            | driven units per driver unit; never zero, so it runs both ways |
| `offset`           | the phase the pair was coupled at, in the driven value's unit  |
| `gears` (optional) | the two gear components it was placed for, driver's first      |

An external gear pair is `−z₁/z₂` (degrees per degree), a pinion in a ring
`+z₁/z₂`, a rack its pinion's pitch radius × π/180 (length per degree). Each
joint measures its value about its own axis, so the stored sign also carries
the two axis senses; Place gears works it out from the placed pair.

Why this shape: joint values already are the assembly's only free numbers
(decision 4), so a relation between two of them needs no change to frames,
poses or the tree solve. The values are settled first, as plain numbers, and
the tree is then placed exactly as before. It is the smallest addition that
moves two joints together, and it is not a loop solver (AS09): a coupling
relates values, it never closes a kinematic loop.

- **One free value per group.** Couplings never form a loop (validation
  refuses one), so every group of coupled motions is a tree and each member
  is a linear function of one value. The solve is exact, with no iteration.
- **Either side drives, and the driver is named.** One member of a group
  leads and the rest follow; another member's own value is ignored. Who
  leads is never worked out by comparing values with the saved ones (a
  motion passing through its saved angle would hand the lead over for a
  frame). It is, in order: the first _driver_ that belongs to the group;
  else the first member, in the group's stored order, that a value is being
  written for; else the group's first member with its stored value. Drivers
  are the motions being moved, most recent first, and travel with the values
  everywhere: the runtime keeps them beside its transient values (a drag or
  a typed value puts its motion first, so it leads even over a value an
  earlier scrub left on screen), a playback frame carries them (a study's
  tracks in track order, which is the stable precedence when two tracks key
  coupled motions), and `assembly.pose.set` stores them (`drivers`) so the
  saved pose is the one that was shown. Every command that writes values,
  limits or couplings settles the group before it returns, so stored values
  always satisfy every coupling.
- **One key per group in a study.** Coupled joints share one track: a new
  study gives a group one, the timeline does not offer a second, and moving
  a part while a study is open keys the motion the study already tracks in
  that group (with the value the dragged pose gives it) rather than adding a
  track the first would overrule. A group is keyed only when the pose moved
  it, judged on the motion the pose drives the group from (the moved part,
  else the study's own track): its value with the pose applied against what
  the study shows for it there, both with limits and couplings applied, in
  its own units. The other members are that value carried through the
  ratio chain, so comparing them would scale the solve's rounding with the
  train; a part put back where the study shows it is no edit, however long
  the train. Moving some other joint never rewrites a key, also one a limit
  holds short of. Once the driving motion has moved, the key is written
  however small the step is on the keyed motion, which may be geared far
  down from the part that was moved. The moved motion must be named: the
  runtime records what the user moved (a drag, a slider, a typed value)
  apart from the drivers a scrub or playback set, and hands only that to
  the study. A pose that writes a value into a coupled group without naming
  a motion of it is refused, not judged from the study's track, where a
  real move of a geared-up shaft and rounding look the same. A value counts
  as written only when it is neither what the study holds for that motion
  nor what it shows for it: a joint's controls write its whole shown array
  back when one motion is edited, so a cylindrical joint's coupled turn
  comes along untouched when its free slide is moved.
- **Limits bound the pair.** The lead value is clamped into the range every
  member's limit allows: a driven joint's limit stops its driver. A drag,
  an Animate sweep and View's playback of a joint all read that narrowed
  range, so they sweep the same travel.
- **A coupled joint must be able to move.** A coupling on a joint the tree
  solve cannot move (it closes a loop, or both of its parts are fixed) would
  leave its mate moving alone. It is refused when the coupling is added,
  again on any later edit that would cause it (fixing a coupled gear in
  place is refused until the coupling is removed), and by storage
  validation.
- **Refused by code** (`coupling:*`): an unknown joint, a joint coupled to
  itself, a rigid joint or a motion the joint does not have, a joint that
  never moves (it closes a loop or joins two fixed parts), a zero or
  non-finite ratio, a second link between motions that already move together
  (`redundant` at the same ratio, `conflict` at another, which would lock
  them), and limits that leave the group no shared position.
- A coupling goes with either of its joints: deleting the joint or its
  component, or changing the joint's kind, removes it. A gear coupling also
  goes with either of its gears (`gears`): a gear keyed to a shaft is not an
  end of the coupled joint, so the joint outlives it. Removing a part or a
  joint in the sidebar names the couplings that went with it in the status
  line (no confirmation; one undo restores them).

Commands: `assembly.coupling.add` (without an offset it holds the current
pose), `assembly.coupling.update`, `assembly.coupling.delete`.

### Exploded view (schema v61)

`assembly.explode?: { offsets: Record<componentId, Vector3> }`: absent
means no part is pulled out, so every older assembly reads unchanged. An
offset is a world translation in the placements' length unit, applied after
the component's solved pose (`T(offset) · pose`), so a part slides straight
out along the drag however its joints turned it.

- **Presentation only.** Offsets never enter the joint solve, couplings,
  playback, the BOM or any rebuild. Showing the assembly exploded is a view
  toggle (Assembled / Exploded in the sidebar), never saved; leaving
  Assemble, the joint tool, Set up motion and Place gears return to the
  assembled view because they pick frames and place parts on the assembled
  pose. Joint glyphs are hidden while exploded.
- **Edited by dragging.** While exploded, a drag on any part (grounded or
  not) slides it along the world axis X, Y or Z whose on-screen direction
  best matches the pointer's first travel, snapped to the document's length
  step (Shift for a free value, Escape cancels). The chip reads the axis and
  the travel ("X +25.0 mm"). Release commits `assembly.explode.set` with that
  part's new offset: one drag, one undo step. Reset in the sidebar clears
  every offset as one undo step.
- **Stored canonically.** A zero offset is not stored, offsets are kept in
  the components' display order, and deleting a component removes its
  offset. Validation refuses an offset for a component that is not in the
  assembly, a non-finite or out-of-range vector, and reserved record keys.
- **Merges per part.** The offsets are a record keyed by component, so once
  the view has an offset the room's three-way merge keeps two devices'
  edits to different parts, and an offset made on one device merges with a
  pose made on the other. Two different offsets for the same part, an
  offset on a part the other device removed, and the first offsets two
  devices make at once (there is no record in the base to merge into) are
  conflicts the submitter resolves; nothing is chosen silently.
- **Not in this slice.** Several named exploded views, step-by-step
  explode playback in motion studies (not asked for here) and trails.
- **On drawings (schema v114).** A drawing's base view can be drawn
  exploded: each part at its solved pose with its stored offset, as
  Assemble shows it, with notes and balloons only; the sheet goes stale
  when a part is posed or pulled out differently. See
  [Exploded views](drawing-mvp-design.md#exploded-views-as03-schema-v114).

Command: `assembly.explode.set` (`offsets` per component, null or zero puts
a part back; `reset` clears every offset first).

Commands, each one undo step: `assembly.components.add`,
`assembly.component.update`, `assembly.component.delete`,
`assembly.joint.add`, `assembly.joint.update`, `assembly.joint.delete`,
`assembly.pose.set`, `assembly.position.save`, `assembly.position.delete`,
`assembly.study.set`, `assembly.study.delete`, and for couplings (v56)
`assembly.coupling.add`, `assembly.coupling.update`,
`assembly.coupling.delete`. A structural edit first writes
every component's solved pose into its placement, so nothing jumps when the
joint graph changes.

### Interference (AS04, no schema change)

Assemble's sidebar has an Interference section under Exploded view. Check
runs an exact pairwise check of the assembled parts in the geometry worker:
every unordered pair of components, each component's live body posed at its
solved pose (the stored joint values; never an exploded offset, a drag or
playback). The check is a read-only query and stores nothing, so it needs no
schema version.

It is M09's body clash query (`packages/kernel-adapter/src/exact-body-clash.ts`),
run on posed copies; AS04 adds no second engine and no mesh test. Per solid
pair: bounding boxes apart prove clearance; otherwise the kernel's exact
intersection measures the shared volume, and where the kernel declines an
intersection it cannot build (a pin in a clearance hole), its exact
difference measures it instead as `volume(b) − volume(b − a)`. A volume above
a floor scaled to the pair (diagonal³ × 1e-9) is interference; its witnesses
are the volume, the box of the shared region and a point that the exact and
robust classifiers both place strictly inside both parts. No shared volume is
clearance, with the certified distance and closest points where the kernel
certifies them (planar faces, sphere pairs) and contact at zero. When no
boolean answers, an interior point still proves an (unmeasured) overlap;
otherwise the pair is reported unknown with the kernel's refusal, never clear.
A component whose body is gone is listed as having no geometry to check.

The list leads with overlaps (largest first), then unknown pairs and
contact; clear pairs are counted. Picking a pair picks both parts and shows
its witness. A result is tied to the model and poses it checked and says
"Out of date" once either changes. The model is named by a hash of its
content (`modelContentHash`: features, parameters, configuration rows, the
assembly), not by the document version alone, since a model can be replaced
at the same version (a room's document adopted in place). A check that
returns after its model changed posts that it is out of date, and one that
returns after Assemble was left posts nothing.

A result is final only when every build it read was clean: the model's, and
that of each configuration row a part is pinned to. Clean is one question
asked of the build's own complete record, with whatever a restored
checkpoint carried (`buildRecordIsClean`): no feature failed (its input, or
nothing, stands where its result should be), none built a shape the build
refused, and nothing it built waited on a text font or an imported file
still to come. Anything else is provisional and reads "Not final": it is
never posted or reused as current, never speaks for the pairs a sweep
leaves at rest, and its row is never held for a later request. Whether a
build waited is judged for each feature as it runs and never taken back: a
face that loads while a later feature builds does not clear it.

A check builds its own rows and starts at once; it never waits for the rows
the view draws, which the view builds on its own, and nothing is queued
behind them. It reads them once, as they stand when its result is posted:
a result posted while a pinned row on screen was a stand-in, was refused,
or had still to land is not final, so a font or source that never resolves
gives "Not final" rather than an endless wait. That is decided then and not
again: a row that lands afterwards never makes the earlier result final,
and a sweep never takes it for the pairs it leaves at rest; only checking
again does. (The adapter replays a row's stored profiles where Assemble
solves its sketches first, so the two builds of a row can differ; #2464
tracks making them agree.) A stand-in the view drew from a build that ran
without a font or a file says a part was still loading; one whose feature
failed with nothing still to come (a fillet too large for its edge) says a
feature did not build and asks for a fix, as the check's own `unbuilt`
does. A row the view built as a stand-in is built again when a text face
lands in the worker, when the model builds to other geometry, and when a
check or sweep is asked for. A row build that is under way is never stopped
for that: it lands, and is built once more only if it lands as a stand-in
begun before the asking.

### Interference through motion (AS04, no schema change)

Under the static check, "Through motion" runs the same exact query at
positions along one motion: a joint's Animate sweep (its limits, or a full
turn for an unlimited angle, a coupled joint only as far as its mates
allow) or a motion study's timeline, couplings followed as in playback. It is read-only and stores nothing.

- **Pairs.** Every pair of parts with geometry is accounted for. A pair the
  motion can move is checked at every position. A pair it holds in one
  relative pose away from its rest pose, as by a study that keys two parts
  to one place for its whole length, is checked there once, and that
  verdict stands for the whole motion. A pair it holds in its rest pose is
  not checked by the sweep: it takes the static check's verdict while that
  result is current, and is otherwise listed as not checked, so the summary
  never says "No overlap" over it. More than 4000 pair checks in one sweep
  is refused by name.
- **Held.** Whether a pair is held is read from the motion's definition,
  never from sampled poses or a tolerance on them: a joint sweep moves the
  swept motion, a study every motion whose track's keys do not all hold one
  value, and whatever is coupled to either. A pair is held exactly when no
  such joint lies between its two parts in the solve's tree, and held at
  rest when every joint between them stands at its saved value. A track a
  limit clamps to one value still counts as moving, and is swept, with one
  exception read from the keys and the limit alone: a coupled group whose
  leading motion's own limit holds it at one value for its whole track (a
  0 to 10 limit under keys at 20 and 30) stands still, as the solver poses
  it.
- **Positions.** 37 evenly spaced positions along a joint's sweep (36
  steps), or 8 per second of a study (24 to 120 steps), ends included, all
  in one geometry-worker job on one build: each position poses copies of
  the parts it checks (`assemblyInterferenceSweep` in the adapter). Then,
  four times, each gap across which a pair turns between overlap and no
  overlap is halved. An unknown position decides nothing, so every gap
  between the two decided positions around it is halved instead. A
  refinement the check does not answer is recorded as unknown, so it is
  counted and never asked for again. The requests of one sweep share its
  builds of the configuration rows the parts name: a built row is held
  under a hash of the model's content, so an edit builds it again whatever
  the sweep is called, another sweep's request drops what was held before
  it builds, and what is held stays within 64 MiB. Each
  start and end is found to within 1/16 of a step; where undecided
  positions stay beside a turn, the pair says how far from it the turn
  can lie.
- **Sampled, and said so.** A pair reads as overlapping from its first to
  its last overlapping position, with its largest measured overlap, the
  position it is at and its witnesses; an undecided position is listed and
  never read as clear; a pair with no overlap is "clear at every position
  checked", never plain clear. A pair with a part that has no geometry is
  left out and the part is listed instead. The result states the positions, the step
  and the resolution, and that an overlap shorter than one step can fall
  between positions.
- **Show.** A pair's "Show at" poses the assembly at its worst position the
  way the motion's own player does, never saved by itself: a joint sweep
  overrides that joint alone (its mates follow through the coupling), and
  a study opens at that playhead, where a pose made keys the timeline as a
  scrub does. A result says "Out of date" once the model, the parts or the
  motion change, and then offers no "Show at".

M09's first slice is display-only and separate from this: with a section cut
on, bodies whose display caps overlap inside the cut are drawn over in red,
and the toolbox (or, where it is put away, the "Section view on" chip) names
them and says the highlight is display evidence from the meshes on screen,
not an exact clash check.

### STEP hierarchy round-trip (AS04, no schema change)

STEP export writes the assembly as it is assembled. Each body an assembly
part shows becomes a STEP part whose geometry stays in its own (modelled)
frame. Its occurrence under the project's product carries the part's
solved pose: the stored joint values, never an exploded offset, a drag or
playback. The pose is written as an `ITEM_DEFINED_TRANSFORMATION` from the
inverse-pose frame in the part to the parent's identity frame, its
translation in the file's length unit.

- **Structure.** Objects folders still become sub-assemblies (I02). Bodies
  in no part keep the identity, and a document with neither folders nor
  parts is still one flat product. The written solids are unchanged, so a
  reader that ignores product structure reads the modelled geometry, while
  a structure reader places every part where the assembly put it.
- **Back in.** I02's structure import reads the file back with each part
  as its own body where its occurrence places it, named after the part and
  filed under a folder named after the project. Assemble's first run then
  makes those bodies parts in one step, at the same places. Joints,
  couplings and studies are not STEP content and are not written.

## Interaction

- **First run:** a card lists the document's bodies; "Use N bodies as
  components" adds them in one step, the first grounded.
- **Joint tool (J):** pick the moving part's frame, then the target's. Types
  are suggested from the picks (circle ↔ circle → revolute). Coincident picks
  make an as-built joint; otherwise the moving part snaps, with Flip and
  Rotate 90°. Optional limits use the joint's own units. A second joint on the
  same pair is refused.
- **Set up motion:** the quick path when no geometry needs picking. One
  card asks what stays put (the fixed part), what moves (the first part
  not joined yet), Slide or Turn along world X, Y or Z (Reverse flips it),
  the range and the cycle (once, loop, back and forth; slow, normal or fast),
  and previews that exact sweep while it is open. Create makes an ordinary
  as-built slider or revolute joint on that axis through the moving part's
  box centre, so nothing jumps and the current pose is 0. It fixes a
  floating base first (its own undo step) and then plays the joint. The
  default slide is the base's size along the axis, rounded up to 5 mm, so a
  part resting in a holder lifts clear of it. It refuses a fixed moving part,
  an empty range, and a part that already moves on another joint (that
  would close a loop). "Pick on the model" hands over to the Joint tool.
- **Place gears:** two gear parts are placed at their working centre
  distance and tooth phase (M14). Saved moving together or fixed together
  (one rigid joint). Moving together: each gear gets a revolute joint about
  its own axis (a rack a slider along its teeth) on the part the pair is
  mounted on, plus the coupling. The card starts on moving together whenever
  that can be made, with Fixed together one choice away. Gears turn about
  fixed axes, so they need that third part; a bare pair with nothing to
  mount it on can only be fixed together, and the card says why. A first
  gear that already turns on a joint about its axis keeps that joint and the
  second gear joins the same part, which is how a train is built gear by
  gear. A joint's details name its coupling and can remove it; couplings are
  made only here (gear pairs) until AS08.
- **Drag:** the nearest movable joint between the dragged part and the ground
  takes the drag; turns use the angle rig about the joint axis, slides project
  onto it; the value soft-stops at its limits.
- **Animate (AS06):** Play on a joint sweeps its limits (or a full turn) once,
  on a loop or back and forth; time-pure, so dropped frames never change the
  motion.
- **Motion studies (AS07):** a timeline of keys per joint value with scrub,
  easing, speed and loop modes. While a study is open, moving a part keys it
  at the playhead (a new study opens at its end). Playable in View mode,
  which plays each joint's Animate sweep when a project has no studies.

## Limits and follow-ups

- Frames are stored as numbers with their picked source; re-resolving them
  after a body is reshaped is a follow-up (today the stored frame is kept).
- Loops (AS09), couplings beyond gear pairs (a general ratio between any two
  joints with its own editor, screw couplings on one cylindrical joint) and
  video export (AS08). Interference through motion is sampled (above); joints
  do not travel through STEP (above); an exact swept-volume
  check is not built. The BOM, stored exploded offsets and exploded drawing
  views are AS03 (above).
- A coupling's ratio is fixed when the pair is placed: editing a gear's
  tooth count or moving a joint's frame afterwards does not update it. When
  a gear's teeth no longer give the stored ratio, the joint's details (and
  Place gears, reopened on that pair) warn and ask for the pair to be placed
  again; nothing is changed for the user. The gears checked are the ones the
  coupling records (`gears`), not the ends of its joints, so a gear keyed to
  a shaft and two gears sharing one shaft are each judged against their own
  mate. A moved joint frame is not detected.
