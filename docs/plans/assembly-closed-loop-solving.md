# AS09 closed-loop assembly solving

Design for [AS09](../../ROADMAP.md#as09), building on the joint and
preview/commit contract in [AS02](../../ROADMAP.md#as02). The first moving
mechanisms are a planar four-bar and an in-line slider-crank. A one-stage
scissor lift proves more than one closure in the same mechanism. These are
kinematic solves over joint values. Load, friction, collision response and
automatic assembly-mode switching are outside this design.

## Current contract and graph

[The shared solver](../../packages/shared/src/assembly-kinematics.ts) applies
limits and affine couplings, then traverses a spanning forest in either
direction using component-local frames. A grounded component keeps its
placement. A floating tree uses its first component's placement as the root.
[`unsolvedAssemblyJoints`](../../packages/shared/src/assembly.ts) builds the
forest in saved joint order with union-find. It treats all grounds as one
connectivity node and marks cycle-closing edges `loop` and direct joints
between grounds `grounded-both`. The closing joint is stored and reported
as unsolved. The tree solve skips its motion.

Reuse this ordered forest and record each skipped edge's fundamental cycle
(the edge and the unique forest path between its endpoints). Keep the actual
ground placements in forward kinematics. A path through the virtual ground
node contains two fixed world transforms, with no motion between them. Use
instance IDs for vertices, including when parts share a source. Record
physical cycles separately from ground-induced closures and keep direct
ground-to-ground edges in the existing `grounded-both` category. Initially
refuse ground-induced closures for nonlinear solving. They can later use the
same residual with both root poses fixed.

Group cycles that share joint coordinates or are linked by a coupling.
Include paths from the anchored root where needed to compute each frame.
Bridge joints outside these dependencies propagate poses through forward
kinematics without adding independent closure work. Recompile on joint,
frame, limit, ground, coupling or source-placement revisions. Changes to a
driver value only update the numeric solve. Forest choice determines traversal
and reproducible diagnostic ordering. It does not decide which mechanism
coordinate the user can drive.

## Formulation

For joint `e`, let `Pp` and `Pc` be its parent and child component
poses from the forest. Let `Fp` and `Fc` be the local joint frames, and
`M(qe)` the existing joint transform at its joint values. Each closing edge
contributes the error transform

    E = inverse(Pc Fc) Pp Fp M(qe)

A valid solution makes each `E` identity. Include the DOFs of the closing
edge in the unknowns unless fixed by a driver, limit or coupling. Active
driver coordinates and zero-width limits are fixed. Other coordinates may
move within their bounds. Validate every edge against its original frames
after solving, including the tree edges when reading a saved pose.

| Approach | Trade-off |
| --- | --- |
| Closed-form mechanism solvers | Fast and give explicit modes and reach for known layouts. A separate formula per topology would make support depend on recognizing the mechanism. Use these as independent test oracles. |
| Newton on a square system | Fast near a regular root. Choosing a square subset of closure rows can miss a broken constraint, and a direct inverse fails at rank loss. |
| Bounded damped least squares over joint values | Reuses existing forward kinematics, handles rectangular residuals and tolerates dependent rows. A small step or a low objective alone is insufficient evidence of closure. |
| Solve all component poses with joint constraints | Can generalize to more types of mates, at the cost of additional variables, free-body gauge choices and a second representation of each joint's motion. |

Use a bounded Levenberg–Marquardt solve in joint coordinates. For the first
planar slice, qualify compatible parallel revolute axes, in-plane slider
directions and constant out-of-plane geometry. The planar objective uses
two in-plane translation components and the relative rotation about the
plane normal. Always check all three translation components and the full
relative rotation for acceptance. A later spatial slice can use the three
translation components and a shortest-arc rotation vector, with a
deterministic quaternion sign and a step limit near its half-turn cut.

Scale translation residuals by a fixed characteristic length per solve block
derived from the joint-frame separations, with a 1 mm floor. Normalize
angular variables in radians internally and keep degrees and mm at existing
API boundaries. Solve the damped system by QR or SVD, with a deterministic
rank cutoff on the undamped, scaled Jacobian. Start with bounded finite
differences for the small planar slices, using a one-sided derivative at a
bound. Retry with a shorter step when a bound or trust region rejects the
proposal. Include active bounds in the step and recompute the residual after
any projection. Use displacement from the seed to choose among equally
valid local poses. A seed preference must never trade away closure.

Proposed initial acceptance targets are a maximum 0.001 mm translation norm
and 0.00001 rad relative angle per closure, with no tolerance growing with
assembly size. The linear target matches the current joint pick coincidence
distance. The angular target is a new closure criterion on the entire frame.
Test both against long and short links, reverse traversal and scaled copies
before freezing them. Rank and step tolerances serve the numerical solve.
The physical residual and each joint bound decide acceptance.

## Modes, drivers and rollback

- Seed from the last accepted pose on the current branch during a gesture,
  otherwise from the saved joint values. Keep revolute values unwrapped
  across full turns, including in a coupled group. A signed triangle area
  for a four-bar, connecting-rod projection for a slider-crank and signed
  lift height for scissors provide mode witnesses in the planar slice.
  Require the witness sign to remain on its starting side until the
  mechanism reaches the singularity band. Use bounded continuation in
  driver space, subdividing large requests. Stop at the last accepted
  step on a toggle, limit or discontinuity. Leaving a stop in the reverse
  direction must recover without starting a new drag.
- Start with a named joint control or drag on a qualified anchored revolute
  or slider axis. Today's drag math assumes a fixed upstream axis.
  A follower with a moving axis needs a later point-target drag design.
  Check that the requested driver spans a local mechanism motion. If its
  value is stationary at a fold, request a different driver. Multiple
  explicit targets are hard constraints after ordinary limit handling and
  coupling precedence. Report disagreement instead of introducing a least
  squares compromise between targets.
- [AS07](../../ROADMAP.md#as07) supplies interpolated values and explicit
  track order. For a loop, a scrub, a playback frame and an export of the
  same study time must recover the same mode from a deterministic saved
  seed. Continue from the saved pose to the first key pose and along the
  keyed path with bounded steps that include key times. Session checkpoints
  may memoize that path by study and assembly revision. They cannot change
  the result based on frame drops, scrub order or playback direction. Stop
  at the first segment that fails closure or crosses the singularity band.
  A playback wrap restarts from the same seed. A ping-pong playback samples
  the same path backward. Key the actual driver only. Values that follow
  closure belong to the solved pose, even if several followers move.
- Publish poses and values together only after validation. Keep the last
  closed pose on a rejected edit. At a drag soft stop, a release may commit
  the last accepted, visibly displayed value as one undo step. Typed
  edits and failed saved-position restores are atomic refusals. Escape,
  undo and document changes discard transient seeds and any queued work.
  Export and interference checks may consume a successful solve.
  They must refuse an unsolved loop, including any unsolved sample in a
  sweep, instead of treating its open-chain display as authoritative.

## Diagnostics and coupling

Report the affected joints and, where applicable, driver, limiting bound,
linear and angular residuals, and local mobility. Exclude driver rows when
computing the mechanism's intrinsic mobility. Compute local internal DOF as
the number of independent coordinates after affine and fixed-value
elimination minus the rank of their closure Jacobian at a regular pose.
A free assembly root keeps its six rigid-body motions. An active unilateral
limit restricts feasible motion directions and does not simply remove a DOF.

| Proposed diagnostic | Evidence and behavior |
| --- | --- |
| `loop:unsupported` | Unsupported joint kinds, ground-induced closure, or a block outside the qualified shape/size envelope. Keep the joint and show “Not solved”. |
| `loop:redundant` | A whole constraint block is implied by the others. Require a regular pose, unchanged rank when removing that block, and structural proof or agreement at independent nearby feasible samples. Without proof, report dependent equations only. Keep all residual checks. A confirmed duplicate on insertion can be refused by name. |
| `loop:over-constrained` | Known incompatible closure, conflicting hard inputs, or an empty admissible interval. Name the blocking joint or bound when isolation proves it. A feasible loop with zero mobility is locked. Refuse motion with `loop:locked`. |
| `loop:singular` / `loop:driver-unavailable` | Regular mobility changes near a toggle, or the chosen driver has no local leverage. Keep the accepted side and explain the stop. |
| `loop:no-closure` / `loop:budget` | Residual exceeds tolerance, or the continuation/iteration budget ran out. Local failure alone establishes neither global infeasibility nor redundancy. |

Planar mechanisms naturally give dependent rows if checked in full 3D.
A rank drop at a toggle is also expected. Neither establishes a redundant
joint. A loop whose constraints accidentally remove intended mobility can
still close and must report its measured mobility.

[AS08](../../ROADMAP.md#as08) already represents a gear or rack relation as
`driven = ratio × driver + offset`. [The coupling solver](../../packages/shared/src/assembly-coupling.ts)
builds affine groups and intersects inverse-mapped member limits, including
negative ratios. Use one independent coordinate per group before building the
closure Jacobian. Preserve explicit driver precedence within each group. A
group without a driver can follow closure, seeded from the accepted pose.
Solve any groups spanning multiple mechanisms together. An empty interval
in a loop refuses with `coupling:limits`. Independent member clamping
would break the exact relation. Preserve the existing tree behavior outside
the loop solve. Keep the affine graph's current `coupling:redundant` and
`coupling:conflict` checks, which are separate from geometric closure.
Requalify screw and arbitrary ratio through the same affine path as AS08
implements them. Start AS09 with uncoupled loops and keep
`coupling:joint-not-solved` until both edit-time and document validation
can distinguish unsupported joints from solved closing joints.

## Save, load and resource limits

First implement with the existing joint frames, values, component placements,
positions, couplings and study tracks. An accepted commit stores **all**
solved joint values in the affected block in a single document transaction,
including passive closing joints. The committed values seed reopening the
same branch. Save position, restore, freeze placements, export, and study
keying need the same validated result as preview. In particular,
[`settleJointValues`](../../packages/document-core/src/assembly.ts) and
[`keyPoseAt`](../../apps/web/src/lib/assembly/motionStudy.ts) currently settle
through coupling logic alone. Audit every call site before enabling loops.
Keep diagnostics, forest data and continuation checkpoints transient. A
legacy file with an unsolved loop keeps its values on open. Attempt a bounded
solve from them and show the unsolved joint when they do not yield a qualified
closure. Never rewrite a document merely by opening it. If a future slice
supports deliberate branch changes or a study needs its own durable seed,
design a versioned field and qualify old-document replay before introducing it.

Proposed first-slice bounds per solve block are 16 active joint coordinates
before driver elimination, four closing edges, eight nonlinear iterations per
continuation step and four continuation steps per pointer sample. Coalesce
pointer samples and cancel stale results by gesture and document revision.
Profile the full preview path separately from the solve. Target p95 ≤ 4 ms
for the warmed small solve at 60 Hz and ≤ 8 ms on a representative mobile
browser. Use those as measured release targets, with a work cap independent
of wall-clock timing for reproducibility. Benchmark a large assembly with a
small isolated loop as well as the scissor fixture. If the UI exceeds the
budget, move the numerical solve off the main thread and publish only a
current accepted result. Keep the existing fast forest path for open chains.

## Implementation and acceptance slices

1. Share forest and closure detection, preserving the current saved and
   unsolved behavior. Test floating roots, multiple grounds, missing
   endpoints, reverse traversal, graph ordering and repeated instances.
   Audit the AS02 callers for places that currently assume a tree.
2. Prove the pure planar solver on one grounded loop, revolute/slider/rigid
   edges, no couplings. For a four-bar let `A = a(cos θ, sin θ)` be the crank
   tip and `B` the fixed rocker pivot. The coupler tip is an intersection of
   circles centered at `A` and `B` with the coupler and rocker lengths.
   Check both signed intersections, the two reach bounds and tangency.
   Use strict Grashof lengths with the shortest link as input next to
   ground for a full turn, non-Grashof lengths for restricted travel, and
   equality for a change-point stop. For the in-line slider-crank, compare
   the slider with `r cos θ ± sqrt(l² − r² sin² θ)`. Cover both roots, the
   zero-discriminant boundary and an unreachable input. Compare joint
   points and driven values independently of the solver residual code.
3. Wire the qualified driver to preview and single-undo commit. Test axis
   reversal, continuous turns, oscillation near a toggle, limit release,
   cancellation, reload in both modes, and an unreachable typed value.
   Extend closure grouping to a one-stage scissor lift. Check the
   symmetric lift's `height² + span² = linkLength²` using end pivots and
   require both slides and center pivots to agree. Cover conflicting
   constraints, a proven redundant constraint (moved to #2867) and a locked
   but valid pose.
4. Enable qualified coupled loops and deterministic studies once the
   preview and commit contracts agree. Cover a signed ratio across a loop
   and an open chain, a closing-edge driver, incompatible limits and a
   redundant affine relation. Compare scrub and playback after skipped
   frames, in both directions and after save/reopen. Check that manufactured
   follower values do not become motion keys. Exercise positions, assembly
   export and the interference sweep with both successful and refused solves.
   Qualify further joint kinds and spatial loops in subsequent slices.

## Slice 1 record: shared forest and caller audit

[`assemblyJointForest`](../../packages/shared/src/assembly-forest.ts) now
owns the ordered forest. `unsolvedAssemblyJoints` and `solveAssembly` read
it, so the saved and unsolved behavior is unchanged: the same joints close
loops, the same links place each component and poses come out in the same
order. Each `loop` joint carries its fundamental cycle (the forest path from
its parent end to its child end, each step in its joint's sense), the
anchor where the cycle hangs from the rest of the forest, and whether it is
`physical` or `ground-induced` (the path hops between two grounded
components). `grounded-both` and `stale-source` joints are not closures.
Closures are grouped into blocks that share a moving joint or a coupling
group, including a coupling chain through an open-chain joint.

Callers that assume every component's pose is the tree solve's, and that a
loop joint never moves, are listed here for the later slices:

| Call site | Tree assumption | Slice |
| --- | --- | --- |
| `freezePlacements`, `settleJointValues`, `setAssemblyPose` (`packages/document-core/src/assembly.ts`) | Values settle through limits and couplings only; freezing reads tree poses. | 3, 4 |
| `keyPoseAt` (`apps/web/src/lib/assembly/motionStudy.ts`), `MotionStudyTimeline` | A key is any pose's driver value; followers are not distinguished. | 4 |
| `assemblyViewModel` (`apps/web/src/lib/assembly/assemblyView.ts`), viewport drag (`dragSpecFor`) | Preview poses from the tree solve; drag axis from the upstream tree link. | 3 |
| `chainOf` in `assembly-interference-sweep.ts`, `assemblySweepPoses`, `assemblyInterference` | Rigid carriers found by walking tree links; poses from the tree solve. | 4 |
| Export (`kernel-adapter` `exact.ts` placements), `animationExport`, exploded view | Write or draw tree poses as authoritative. | 4 |
| `movingJointOf` (`gearCoupling.ts`), `motionSetup.ts`, `gearMeshJoint.ts`, `AssemblyPanel`/`AssemblyDetails` `links` | Walk links to the nearest moving joint; refuse a new joint the tree reports unsolved. | 3 |
| `couplingAddError` / `couplingsError` | A coupling may not name an unsolved joint (`coupling:joint-not-solved`). | 4 |

## Slice 2 record: pure planar solver

[`solveAssemblyLoops`](../../packages/shared/src/assembly-loop-solver.ts)
solves qualified planar blocks (revolute, slider and rigid joints; parallel
revolute axes and in-plane slider directions; at most four closing joints and
16 joint motions; no couplings; no ground-induced closure) from a driver value.
It is not yet wired to preview, commit or any other caller. The implementation
follows the formulation above, with these choices recorded for review:

- The mode witness is the sign of the passive Jacobian's determinant when it is
  square. For the planar four-bar and slider-crank it has the sign of the
  signed triangle area and connecting-rod projection named above, which the
  oracle tests check across full sweeps. Every step, square or not, must also
  keep a positive determinant of the new passive Jacobian projected on the
  accepted pose's kept singular directions, so a step across a toggle is
  refused even where no absolute witness exists.
- The singularity band is the passive Jacobian's smallest kept singular value
  over its largest, `1e-3` on the scaled Jacobian. The rank cutoff is `1e-8`.
- Work caps per request: eight corrector iterations per step, four accepted
  continuation steps and eight rejected (halved) attempts. The design proposed
  only the first two. The extra cap lets a stop approach within 1/256 of a step
  of a fold, and the work stays bounded without timing.
- The tangent predictor limits each step so that no passive coordinate is
  predicted to move more than 0.25 scaled units (radians or characteristic
  lengths). Steps therefore shorten toward a fold and lengthen when leaving it.
- A passive limit that blocks motion reports `loop:over-constrained` and names
  the bound. `loop:redundant` is not reported yet: see slice 3's third
  part and #2867.
- A driver outside a loop still moves while another loop stays open. The
  result then says `closed: false` and lists that loop's closing joints in
  `open`. Export, interference and other callers that treat poses as
  authoritative must require `closed`.

## Slice 3 record, first part: driving a loop from Assemble

[`driveLoop`](../../apps/web/src/lib/assembly/loopDrive.ts) connects the
slice-2 solver to the edit layer. When a drag, a slider or a typed value
moves a joint motion that belongs to a qualified loop, the solved values of
every joint in that loop go into the edit layer together. The next sample
therefore seeds from the last accepted pose. Commit saves the whole loop as
one undo step through the existing `setAssemblyPose`, and Escape or a
document change discards it. Rollback works as follows:

- A drag or slider is a gesture. It holds the farthest closed pose the solver
  reached and explains the stop. Driving it back recovers without starting a
  new drag.
- A typed value is atomic: a refusal leaves the edit layer and the document
  unchanged. A typed request may take 64 continuation steps.
- `loopNotice` in the runtime carries the diagnostic, which the joint's details
  show. The drag chip shows the held value marked "stopped".

The view model calls a loop **solved** when its shown values already close it.
That check runs no corrector iterations, so opening a file never rewrites it.
A solved closing joint leaves `solution.unsolved` and is shown as following its
loop. `graphUnsolved` keeps the joint graph's report, which coupling checks
still read: `coupling:joint-not-solved` stays until coupled loops are solved
(slice 4). In the viewport, only joints on a fixed axis drag: their upstream
part is carried by no moving joint of the loop. A follower is set by name in
its details. A loop the solver declines (coupled, spatial, ground-induced)
keeps the single-joint drag it had. Driving the closing joint itself came
with slice 3's fourth part. Animate sweeps, studies, positions and export of
loops remain for slice 4.
Until then a sweep never plays a joint of a solved loop on its own: the Play
button, the row's Play, the shortcut and Set up motion all decline it. A
sweep already playing stops when the shown loop becomes solvable, for example
after a coupling is removed, a part is rebuilt or a pinned configuration row
builds a part. Loop edits also read which parts are live from the document the
viewport draws. A drag the loop refuses partway through ends where it began
and saves nothing. While a motion study is open, a solved
loop's joints cannot be edited: the panel disables their controls and says
why, and the viewport does not drag them. The runtime also refuses such an
edit as a backstop. Study keys interpolate each joint on its own, which
would open the loop between keys.

## Slice 3 record, second part: the one-stage scissor lift

The slice-1 grouping already puts both closures of a one-stage scissor lift
into one block, because the two cycles share moving joints. The slice-2
solver closes it without new code paths. The joint kinds are revolute, slider
and rigid, so each pin-in-slot end is a slide block: a slider on the base or
top plus a revolute to the link. That gives six parts, seven joints, two
closures and a measured mobility of one.

[`test/assembly-loop-solver.test.ts`](../../test/assembly-loop-solver.test.ts)
reads every point from the tree solve's poses and checks the following:
- `height² + span² = linkLength²` at the end pivots;
- both slides travel the same span;
- both centre pivots meet at (span/2, height/2);
- each link's far end lies on its top pivot;
- the top stays level.

These hold to 1e-4 mm across the lift's travel for 100 mm and 7.5 mm links,
for a lift raised above or lowered below the base, and in inches and metres.
Driven from the base slide, flat (span = linkLength) is a fold between those
two assembly modes, and they carry opposite witnesses. Driven from the base
pin, flat is not a fold: the pin turns through it continuously, so the
raised and lowered lifts form one branch for that driver. A slide pushed
past the links' reach stops on its own side short of flat with
`loop:singular`. Reversing from that stop recovers without a new gesture.
`apps/web/src/lib/assembly/loopDrive.test.ts` drives the lift from the base
slide in Assemble and commits all seven joints as one undo step.

The scissor lift led to these solver changes:

- **Singular stops.** A stop is `loop:singular` only when the motion ran into
  the fold: the singular-value ratio is below 0.05, and it either fell from
  the best-conditioned pose the request reached or nothing could move. The
  scissor's ratio sits near 0.04 even at regular poses, so a short step back
  from its flat stop was misreported as "cannot pass without flipping". It
  is now a budget stop, and the next sample continues. A fold reached after
  leaving the opposite fold stays singular. Steps shrink as a fold nears, so
  a request that spends its step budget while conditioning worse may be
  short of a fold or short of a value it reaches. A look-ahead of up to 16
  more steps from the stop (`LOOP_MAX_PROBE_STEPS`), whose poses are never
  kept, tells them apart (#2813): the stop is singular only when the
  look-ahead ends at a fold before the requested value; reaching the value,
  a limit, or the end of its own steps leaves a budget stop, and the next
  sample carries on.
- **Mode check.** Each kept singular direction of the passive Jacobian must
  keep its sign across a step, not only their determinant. Driven from the
  pin, a scissor lift's zero span (both links in line) loses two directions
  at once, so the determinant keeps its sign there. The lift now stops short
  of zero span instead of jumping over it in one step.
- **Singular seeds.** A seed whose closure rows should fix every passive
  coordinate but do not is refused before any motion. An example is a lift
  saved at zero span, where the driver would leave a second branch to
  chance. Only rows a coordinate acts on count: a row nonzero at the seed or
  at a fixed probe pose 0.01 scaled units away in every coordinate. The
  angular row of a loop of sliders moves with nothing, so a regular
  two-degree-of-freedom slider loop still drives. Rows that depend on one
  another everywhere without being zero are not detected; such a loop is
  refused, not guessed.
- **Limit stops.** A passive coordinate resting on its limit at the stop,
  which the motion pushes further into it, names that limit
  (`loop:over-constrained`), even close to a fold. A limit the motion only
  touches leaves the stop's own cause. At an extremum of the coordinate
  the first-order push is zero, as it is for a limit that never binds, so
  the refused attempt is repeated from the stop with that limit freed
  (#2812): it names the limit when it closes on the branch past it, by more
  than the closure tolerance absorbs with the coordinate held on it. A
  limit the corrector stalls just inside (within the contact distance) is
  named only by that trial, never by proximity alone. A trial that lands
  past a fold (a refused attempt that crossed one) is halved, down to the
  finite-difference step, until it closes on the branch short of the fold
  (#3041). A limit
  the stop itself rests on is tried too, for an attempt that crossed a fold
  without the corrector ever reaching the limit. A
  clamped pose closes to the 0.001 mm acceptance target rather than the
  polished one.

## Slice 3 record, third part: conflicting, locked and dependent loops

This part delivers three things:
- conflicts named in open loops;
- locked loops shown as solved but unable to move;
- a `dependent` list on every closed block report.

It claims no redundancy. The `loop:redundant` code stays defined, but
nothing reports it.

**Dependent, and why redundancy moved.** Removing a closure takes away its
three rows and the joint motions only its own cycle uses, such as the third
crank of a double parallelogram. A pin repeated on another's axis uses no
motion of its own beyond its angle. Counting equations, a closure adds
`rank(all) − rank(rest)` independent ones. It is listed as `dependent` when
it adds exactly as many as its own motions, so the rest moves as it did
without it, and fewer than its three rows, so some repeat the rest. A dyad
or a rigid triangle adds three for three rows and is not dependent.

This count holds at one pose and proves nothing more. It carries no
diagnostic and no note.

The pull request first proved redundancy numerically, by marching the rest
of the block along every direction it can move and requiring the closure
to stay closed to 1e-2 of the tolerances. Four review rounds each found a
tolerance-sized way to make it report a false "redundant":
- a limit binding past the travel;
- a cached proof reused for another block;
- axes tilted inside the planar tolerance at long levers;
- a locked pose that splits a small disagreement between two closures,
  including one below the corrector's polish.

A redundancy note that can be false is worse than a missing one, so the
numerical proof was removed. A rule reporting only exact repeats (the same
joint drawn twice on the same two parts) was also built. Saved documents
cannot hold such a repeat, though: the schema check, the add-joint command
and the joint editor all refuse two joints between the same two parts. So
it was dropped too.

Redundancy reporting with an exact proof is #2867. Its first part is exact
repeats through rigid groups, which documents can hold. Its second part is
general redundancy such as the double parallelogram, with the review
rounds' cases as its acceptance tests. Issue #2811's coincident pins exist
only in assemblies built directly for the solver; they are now listed as
dependent.

**Open loops and conflicts.** A local correction proves nothing about the
rest of the travel: the loop may still close within its limits somewhere
else. So a seed that does not close stays `loop:no-closure`. The solver
then frees its hard inputs one at a time from the same seed. Hard inputs
are every limit, and every motion a zero-width limit pins; the driver's own
limit is never freed. The message names each input whose release alone
closes the loop nearby, past that input, re-read in full 3D. When exactly
one does, that input is the diagnostic's bound. The conflict is proven,
and reported as `loop:over-constrained`, only when nothing else in the loop
can move, because every motion is pinned or is the driver. A status check,
which otherwise corrects nothing, first runs the same correction with the
limits as they are.

**Locked.** A closed block with zero mobility shows in the joint panel as
solved and locked, with its inputs disabled; driving it is refused as
`loop:locked`. A dependent closing joint carries no note. A loop that does
not close shows its message, naming any limit or pin in the way, on every
joint of the loop.

Tests:
- [`test/assembly-loop-solver.test.ts`](../../test/assembly-loop-solver.test.ts),
  "dependent, conflicting and locked loops", covers:
  - conflicts, unchanged from the numerical-proof version:
    - a rocker limit wholly outside the rocker's travel, named as the limit
      to pass in a full solve, a status check and a refused drive;
    - a rocker range reachable elsewhere, which is not called a conflict;
    - an out-of-plane loop whose freed limit still leaves a 3D gap, so no
      limit is named;
    - two pins that do not both hold while other joints still move;
    - a fully pinned triangle, over-constrained and naming the one pin;
    - a loop that no freed limit closes, which stays `loop:no-closure`;
  - locked: a five-bar whose third pivot moved 10 mm, and a closed
    triangle;
  - dependent with no redundancy claim (no `redundant` list, no
    `loop:redundant`):
    - a double parallelogram, still driven from 60° to 120° against the
      bar's translation oracle;
    - coincident pins on a slider loop (#2811), three pins on one axis, a
      repeated slider, and pins of zero width on a free pin's axis;
    - a dyad on a four-bar, which is not dependent;
  - every case from the review rounds, each dependent and never claimed:
    - a 30 mm third crank parallel only at its seed;
    - a crank 0.03 mm short;
    - pins whose own limits may bind;
    - a part left out of the block, or another set of parts;
    - closing sliders tilted 9e-7 rad, alone and with a second tilted
      closure;
    - pins 1.5e-5 rad apart;
    - a pin fitted below the corrector's polish;
    - a pin 1e-6 mm off another's axis.
- `apps/web/src/lib/assembly/loopDrive.test.ts` covers:
  - the panel notes and the disabled inputs of a locked loop;
  - the open-loop note;
  - a double parallelogram that is listed as dependent, shows no note, and
    drives and commits.

Two joints on the same two parts are already refused on insertion.
Redundancy reporting is #2867.

## Slice 3 record, fourth part: driving a loop from its closing joint

The solver already took any free coordinate of a block as the driver, and a
closing joint's motions are coordinates of its block (see "Formulation").
So this part changes only the joint panel. A solved loop's closing joint
was shown as following its loop, with its slider and typed field disabled.
It now drives the loop like any other joint of it:
- its note reads "Closes a loop: setting it moves the whole loop.";
- its slider is a gesture: it holds the farthest closed pose and explains
  the stop;
- its typed value is atomic: a refusal changes nothing.

A commit saves the whole loop as one undo step, through the same edit layer
as the other joints. A locked loop still disables it, and so does an open
motion study.

In the viewport a part's drag still picks the joint above that part, so a
closing joint is set from its details, not dragged. A closing joint whose
value is stationary where the loop stands is refused as
`loop:driver-unavailable`, as for any driver. Near an extreme of the
closing joint's travel, one gesture sample may run out of steps
(`loop:budget`) and hold its pose: a small step of the tie there turns the
crank a long way. The next sample continues from that pose.

Tests:
- [`test/assembly-loop-solver.test.ts`](../../test/assembly-loop-solver.test.ts),
  "driving a loop from its closing joint", covers:
  - a Grashof four-bar driven from its tie (coupler to rocker) pin, both
    ways. The oracle is the diagonal, |AD|² = b² + c² − 2bc cos γ =
    a² + d² − 2ad cos θ. The crank matches it to 1e-6°, and the coupler
    and rocker tips to 1e-4 mm, with the branch witness held. The drive
    stops as `loop:singular` within 0.05° of each extreme of the tie;
  - a slider-crank driven from its closing slide, against
    s² + r² − 2rs cos θ = l², stopping within 0.05 mm of l ± r;
  - a typed tie past its reach, refused.
- `apps/web/src/lib/assembly/loopDrive.test.ts`, "driving a loop from its
  closing joint", covers:
  - the panel's enabled controls and its note;
  - a slider gesture that commits as one undo step and reopens closed;
  - a hold at the tie's extreme, with the diagonal held to 1e-6 mm, and
    recovery back from it;
  - a typed refusal that saves nothing.

Slice 3 is complete. Next is slice 4: coupled loops (including a
closing-edge driver of a coupling), studies and playback, then positions,
export and interference.

## Slice 4 record, first part: coupled loops

A loop whose joints are coupled (AS08) is now solved instead of refused
with "a coupled loop is not solved yet":
- **One coordinate per coupled group.** The solver uses the couplings the
  tree solve applies (none touching a stale joint or gear), grouped as AS08
  groups them. A coupled group in a block is one coordinate, and every
  member is `scale × lead + shift`, written exactly.
  - The lead is the member on the loop's cycles that moves most per unit
    of the coordinate (radians, or block lengths). The coordinate is then
    scaled like a single joint whichever way the ratios were stored.
  - The coordinate is seeded from the member the tree solve leads from at
    saved values, the group's first stored member.
  - Its range is the lead values every member's limit allows. The range is
    found in the stored lead's coordinate, exactly as `coupledJointValues`
    finds it (slack for limits that only just meet included), then carried
    over.
  - A pose is accepted only if it closes, through the tree solve, for
    every choice of leading member in every group. Preview and save lead a
    group from the motion being moved, an earlier one, or the first stored
    one, so rounding at an extreme ratio can never hand over a pose that
    one of them would rebuild open. A pose is also refused if, rebuilt
    from any lead as saving rebuilds it, any of the loop's values, coupled
    or not, would pass the document's 1e9 magnitude bound. Uncoupled loops
    skip this check, as on `main`: saving clamps each value to its own
    limit.
  - The qualified envelope, outside which a coupled loop is reported
    `loop:unsupported` as before:
    - every member moves between 1e-3 and 1e3 times as far as its group's
      lead, in scaled units (`LOOP_COUPLED_RATIO_RANGE`); further apart,
      rounding of one member's value moves another past the closure
      tolerance;
    - no group is held at one position by its limits: the tree solve
      clamps each member to its own limit there, which no single lead
      value reproduces. A range narrower than the solver's difference step
      (1e-6 in scaled units) counts as held, since a degree range can
      collapse to one value in radians;
    - the groups can be led in at most `LOOP_MAX_LEAD_COMBINATIONS` (8)
      ways.
- **Followers.** A joint off the loop's cycles that a coupling ties to it
  (an open-chain wheel geared to the crank) moves with the loop. The forest
  lists it in the block's `followers`, and its tied motions in
  `followerMotions`; so does the block report. Driving one of those motions
  drives the loop. A follower's other motions belong to no loop, and a
  locked loop disables only the motions it moves. A commit saves the
  follower with the loop as one undo step, and the follower is not swept
  on its own. A joint that follows two loops (a cylindrical joint turning
  with one and sliding with another) would need both solved at once, since
  each loop's pose writes the whole joint: both are reported
  `loop:unsupported` for now.
- **Drivers.** Any member of a group can drive it, with the target mapped
  through the member's ratio and clamped to the group's range. That
  includes the closing joint, which drives a coupled loop as it drives an
  uncoupled one. A stop message gives the value in the driven member's own
  unit.
- **Limits.** A passive group that runs into a member's limit stops as
  `loop:over-constrained`, naming that member and its own side of the
  limit (a negative ratio turns a member's maximum into the lead's
  minimum). A group whose limits leave no position is refused with
  `coupling:limits`, naming its joints. Editing already refuses such
  limits; an older file can still hold them.
- **A coupling through a part that is not built.** The tree solve drops
  such a coupling, but saving a pose settles every coupling, so a pose
  solved without it would save open (#2875). The loop is reported
  `loop:unsupported` ("Gear couples it to a part that is not built") until
  the part builds, and its joints keep the single-joint behaviour of any
  loop this slice does not solve.

Coupled loops on separately grounded bases share no part to solve from, so
they are still reported `loop:unsupported`, as before (#2882).

A coupling that the loop already implies (a parallelogram's crank coupled
1:1 to its rocker) removes no motion, and the loop still moves. One that
removes the loop's only motion leaves it locked. A closing joint is still
never coupled: `coupling:joint-not-solved` stays at edit time and in
document validation. Validation does not solve loops, so it cannot yet tell
a solved closing joint from an unsupported one.

Tests:
- [`test/assembly-loop-solver.test.ts`](../../test/assembly-loop-solver.test.ts),
  "coupled loops", covers a Grashof four-bar (20/70/50/60 mm) at 40°:
  - with an open-chain wheel coupled to the crank at −2, driven from the
    wheel and from the crank. The coupling holds to 1e-9 and the joint
    points match the circle-intersection oracle to 1e-4 mm;
  - the same loop driven from its closing pin both ways, the crank on
    θ(γ) to 1e-6°;
  - a wheel coupled to the rocker at −1, stopping at the wheel's limit and
    naming it on its own side;
  - incompatible coupled limits, refused as `coupling:limits`;
  - a parallelogram coupled 1:1 crank to rocker, still moving with
    mobility 1, and a non-parallelogram coupled the same way, locked;
  - a coupling through a stale part, refused as `loop:unsupported`;
  - from the review and its re-check:
    - two loops sharing a follower, not solved;
    - a 1e-9 ratio whose rounding would rebuild the crank elsewhere, never
      accepted;
    - followers whose rounding differs by lead, with closure checked for
      every choice of lead;
    - one coupling stored either way round, driving alike;
    - groups held by their limits (pinned, or only just meeting), left
      unsolved rather than reported apart or open;
    - ratios outside the envelope (2e7, and 1e-9 with a range that
      collapses), left unsolved;
    - a drive that would store a value past 1e9, refused, including one
      that only a different lead would rebuild past it, or whose
      uncoupled motion rounds past it;
    - a range that collapses in radians, left unsolved;
    - an uncoupled loop still driven to a limit at the 1e9 bound.
- [`test/assembly-forest.test.ts`](../../test/assembly-forest.test.ts)
  checks the block's followers.
- `apps/web/src/lib/assembly/loopDrive.test.ts`, "coupled loops in
  Assemble", covers:
  - the wheel driving the loop, committed as one undo step and reopened
    closed;
  - the closing pin of a coupled loop committed through `setAssemblyPose`,
    saved closed with the coupling exact;
  - a stale wheel leaving the loop not solved;
  - a refused typed wheel value shown on the wheel's own panel;
  - the note for `coupling:limits`;
  - from the review: loops sharing a follower left to single-joint edits
    and drags, and a locked loop locking only the motions it moves.

## Slice 4 record, second part: studies and playback

A motion study now keys one motion of a closed loop, and closure moves the
rest, in Assemble, in the View-mode player and in animation export.

- **The pose at a study time.** `assemblyLoopStudyFrame`
  ([`assembly-loop-study.ts`](../../packages/shared/src/assembly-loop-study.ts))
  takes each loop whose motions carry exactly one track. It first closes
  the loop at the saved pose, at the driver's saved value, so a saved pose
  a rounding open is shown closed, then continues it along the keyed path,
  through fixed checkpoints:
  - 0, every key time of the track, and `LOOP_STUDY_CHECKPOINTS` (120) even
    steps of the study;
  - each checkpoint continues from the one before it, with at most
    `LOOP_STUDY_STEPS` (64) continuation steps;
  - the pose at `t` continues from the last checkpoint before `t`.

  The result is a function of the study time alone, so a scrub, a playback
  frame, a ping-pong on its way back, a skipped frame, a reopened document
  and an export of the same time agree. Checkpoints are memoized per study
  and assembly object, but the cache never changes a result. Other joints
  keep the study's own values, so a loop's base may still move rigidly.
- **Stops.** A loop the study cannot follow holds its last closed pose,
  never the keys' open one. Every later time holds the first stop's pose.
  The frame lists the stop, and Assemble shows it as the loop notice:
  "The loop stops at 1.25 s: …". The notice is shown in the timeline and on
  the loop's joints, and is cleared with the pose. An animation export
  refuses a study whose loop stops at any time up to its end, including
  after its last exported frame, rather than exporting the held pose.
- **Re-solved on edits.** A paused study's shown pose is re-solved when
  the assembly's joints, couplings or components change (a limit edited
  under it), not only when the study does.
- **Outside the envelope, as before.** These loops keep the study's own
  values, as on `main`:
  - a loop whose saved pose the solver cannot close: there is no closed
    pose to hold, so it is a stop at 0, noted, and refused for export;
  - a loop the solver does not drive (`loop:unsupported`);
  - a loop whose motions carry more than one track (competing targets).
- **Which loops.** "Loops the solver drives" are the forest blocks whose
  solve is anything but `loop:unsupported` (`assemblyDrivenLoopBlocks`).
  Keying, Add track and a new study's default tracks treat only those as
  loops; other blocks keep `main`'s behaviour.
- **Keying.** Loop edits are no longer refused while a study records: the
  drag, slider and typed value move the loop as they do without a study.
  `loopKeyPose` then prepares the pose for `keyPoseAt`:
  - the values closure gave a loop's other joints are never keys; a joint
    coupled to the loop keeps, for its coupled motion, what the study holds
    at that time, while its other motions key what the pose gave them;
  - of a loop the pose moved, one motion is keyed: the one the study
    already keys there, else the one that was moved;
  - it refuses, with a note, when the study already keys more than one
    motion of a loop the pose moved.

  Add track no longer offers the other motions of a loop the study keys,
  and a new study gives each driven loop one track.
  The joint panel and viewport drags no longer lock loop joints while a
  study is open.
- **Not in this part.** An Animate sweep of a loop joint stays off, as on
  `main` ("moved by hand for now"); a View-mode sweep is played through
  the study frame, so it closes. Positions, assembly export and the
  interference sweep are the third part.

Tests:

- `test/assembly-loop-solver.test.ts`, "motion studies of loops", covers:
  - a crank keyed past a full turn and back, closed at every time against
    the circle-intersection oracle;
  - the same poses, to the last bit, however the times are asked: forward,
    reversed, scattered, and from a reopened (JSON round-trip) document;
  - a non-Grashof crank keyed past its reach, held at its first stop;
  - a saved pose a rounding open, started closed;
  - a saved pose past the loop's reach, left to the study's own values
    with a stop at 0;
  - a loop keyed on two motions left to the study's own values.
- `apps/web/src/lib/assembly/loopDrive.test.ts` covers:
  - a loop moved while a study records, keyed on the crank alone, the
    rocker re-keying the crank, Add track offering nothing more of the
    loop, and the panel editable;
  - playback after skipped frames and on a ping-pong's way back, equal to
    the scrub of the same time and closed against the oracle;
  - a new study with one track per driven loop (four for a spatial loop
    the solver does not drive), played closed;
  - a paused study re-solved when a limit changes under it;
  - an independent motion of a joint coupled to a loop, keyed, and a
    keyed shaft coupled to a loop on both its motions keyed on its turn
    alone;
  - a stop held and noted, cleared by `stop()`, and an export refused,
    also when the stop falls after the last exported frame.
- `apps/web/src/components/viewer/assemblyViewport.test.ts` checks that a
  loop joint drags with a study open and its release keys the pose.

Slice 4's third part followed: positions, export and interference.

## Slice 4 record, third part: positions, export and interference

Nothing that treats a pose as the assembled product describes a loop the
solver drives while that loop is open. Each such output either closes the
loop through the solve or refuses, naming the loop.

- **Which loops are open.** `assemblyOpenLoops`
  ([`assembly-loop-study.ts`](../../packages/shared/src/assembly-loop-study.ts))
  lists the loops the solver drives that do not close at given values. It
  defaults to the saved values, and checks without corrector iterations,
  as Assemble shows them. `assemblyOpenLoopMessage` names the loop's
  joints, and the solver's reason when there is more to say than "does
  not close". Loops the solver does not drive (`loop:unsupported`) were
  not listed here, so they behaved as on `main`; they are listed when
  their closing joints do not line up since #2892 (see "Loops the solver
  declines" below).
- **File export.** STEP, IGES and the mesh formats place every part a body
  shows at the tree solve of the stored values (AS04). That code runs in
  the exact kernel's worker chunks. So the geometry worker client asks
  `exportLoopRefusal`
  ([`loopExport.ts`](../../apps/web/src/lib/assembly/loopExport.ts)) from
  its own lazy chunk before it posts an export that could place parts.
  The client asks only when the assembly has joints and the format places
  parts. The gate is Assemble's warning evaluated at the saved values,
  which are what the export writes: the export is refused, whole and with
  the loop's message, exactly when Assemble, shown at the saved values,
  warns that a loop of the active configuration does not close (owner
  decision, option A, 2026-12-07). A drag or a scrubbed study frame is not
  written (`exportAssemblyPlacements` solves the saved values), so it does
  not decide the export. The check is Assemble's own answer, not a copy of
  it. It builds the view Assemble's panel builds
  (`panelAssemblyView`, the same built-and-not-consumed rule) and takes the
  blocks Assemble marks open (`openLoopWarnings`, which the joint warning
  `loopJointNote` also reads, so a block the solver declines is never one).
  It judges the document handed to the export, the one the worker writes,
  so it is a pure function of what is exported, with no state of the
  panel's to race against. In Assemble, the panel shows that same document
  unless a part is pinned to another configuration row: it then draws that
  part from its row's build, which the document does not hold. An
  assembly with a part pinned to a row of the table other than the active
  one (as `assemblyRowDrawnParts` decides) is therefore not checked, and
  exports as on `main` (#2898): a missing body can even turn a block the
  solver declines into an "open" one, so no guess is made. An earlier
  round had the panel register the document it shows for the check to
  read; every review round found another export path that captures its
  document across an await before the check reads it, so it was removed.
  There is no filter of its own: a part a
  parameter hides keeps its built body, so Assemble keeps it in the loop,
  and while that loop is open the export is refused. Where Assemble shows
  no warning, the export goes through as on `main`. An export of bodies no
  part was made from carries no placement, so it is not refused. Any body a
  part's body was made into (a split, a fillet) may stand for that part.
  An export of another configuration row is not checked (#2897).

  The writer places the parts its own build holds, and that can differ
  from what Assemble shows: a part whose representation is missing or
  marked consumed by another row or an older build, which the writer
  rebuilds, or a part pinned to another row. Review
  rounds found such cases where the export writes a loop open. A
  main-thread check against a union of guessed part sets caught them, but
  also refused ordinary exports `main` makes: a linkage with one link
  suppressed, directly or by a configuration row, and the others moved.
  The owner chose to check only what Assemble shows on the main thread.
  Since #2898 the writer checks too, against the set it places:
  `exportAssemblyPlacements` asks `exportOpenLoopRefusal`
  ([`export-loop-check.ts`](../../packages/kernel-adapter/src/export-loop-check.ts))
  with exactly the parts its own solve leaves out, so the loops checked
  are the ones its placements pose, and refuses with the same message
  whenever the file writes a part. A part pinned to another row that the
  model shows no body for, that a clean build of its row shows none for
  either, and that no other part's row lends a body to, is left out of the
  solve, as Assemble's solve leaves out a part with no shown body (`AssemblyRowDraw.leftOut`, #3045); an export
  that places a part of an assembly with joints builds every pinned row
  to know, in scope or not, reading what each shows from the builds, not
  from the document's stored geometry (an adapter without a row solve
  builds no more rows than before). A pinned part whose body the
  model shows stays in the solve, as in Assemble's, which only hides its
  mesh. Any other part pinned to another row that the file writes neither
  from that row nor from the active build is kept by the solve but is not
  in the file (its row failed, stood in, or may build it): a loop through
  it is refused only where a closing joint between parts the file may
  hold does not line up at the writer's poses. That covers a part the writer
  rebuilds, a part dropped from the export's build, another row's export
  and a part placed from its pinned row, with no window between a
  captured document and the check. The check and the loop solver it runs
  sit in their own chunk, loaded before an export build of an assembly
  with joints, so the `exact` chunks gain only the call. The main-thread
  gate still refuses what Assemble shows open (option A), so the
  over-refusals it makes where the writer would place no loop remain.
- **Interference at rest.** `assemblyInterferenceOperands` returns `open`
  when a driven loop is open at the stored values. The panel then shows
  why and disables Check.
- **Interference through motion.** `planAssemblySweep` refuses:
  - a rest pose with a driven loop open;
  - a joint sweep of a motion a driven loop moves (one motion set alone
    would open the loop; #2894);
  - a study keying more than one motion of a driven loop;
  - a study whose loop stops: the frame at the study's end lists any stop,
    since a stop holds every later time.

  Otherwise a study's positions are posed from `assemblyLoopStudyFrame`,
  the same closed frame the timeline, the player and animation export
  use. `sweepMovedJoints` counts every joint of a driven loop a study
  moves, and the joints coupled to it, as moved. So a link that turns by
  closure alone (a rocker against the ground) is swept, never left with the
  rest-pose verdict. A loop the solver does not drive keeps the study's own
  values, so only its keyed joints move, as on `main`. "Show" poses a
  position from the same frame, with the same units and stale parts.
- **Positions.** Saving is refused while a driven loop is open at the shown
  pose, checked when Save position is pressed and again when the name is
  committed. Applying a position settles its values through the couplings,
  as `setAssemblyPose` does, and is refused whole when they leave a driven
  loop open. Both refusals are said as refusals in the status.
- **Not in this part.** Drawing exploded views still draw the stored values
  (#2893). Animating or sweeping a loop joint directly is #2894. The
  solve's preview timing budget is unmeasured (#2895).

Tests: `apps/web/src/lib/assembly/loopDrive.test.ts`, "positions, export
and interference of loops", covers:

- a study of a four-bar swept through 25 positions, each with the tie
  closed within 0.001 mm and the whole loop counted as moved (the
  ground–rocker pair swept);
- the sweep refusals above, each with its message;
- the rest check passing a closed loop and refusing an open one;
- an export of an open loop refused, also for one part's body, and not for
  a body no part shows;
- a loop Assemble shows broken exported: a part unbuilt, carrying a stale
  consumed flag, or a consumed bypass with an unbuilt rocker (the last two
  are #2898's cases);
- a part a parameter hides, or a body it was consumed into, kept in the
  open loop Assemble shows and refused; a hidden bypass in a block
  Assemble declines exported; and a row id the table does not hold taken
  as the active row and checked;
- an assembly with a part pinned to another row exported unchecked: a
  rocker suppressed in the active row and completing the loop from its
  row, a hidden part, and a part outside the loop (pinned to the active
  row, or to an id the table does not hold, it is checked);
- both formats of a two-format mesh package given the same answer for the
  same document;
- a saved loop that closes exported while a scrubbed study frame shows it
  open, and a saved open loop refused while a frame shows it closed;
- the gate and Assemble's warning agreeing on a matrix: open, closed, a
  link suppressed directly or by the active row, hidden by a parameter,
  removed, and a block Assemble declines, with a part pinned to another
  row on the side not checked;
- another configuration row exported, open, closed or declined, while the
  active row refuses its open loop (and, since #2892, a declined loop that
  does not line up, exporting one built closed);
- a four-bar whose rocker is suppressed, directly or by the active row,
  exported with its other links moved, and refused again once a row that
  builds the rocker is active;
- an export of a part a parameter hides refused while its loop is open,
  also of a body made from that part's, and not checked once the part is
  pinned to another row;
- a study keying a declined loop moving only its keyed joint, as on main;
- positions saved and applied when closed, refused when open, a refused
  chip in the panel executing nothing, and a save refused when the pose
  opened while the name was typed.

`apps/web/src/hooks/useGeometryWorker.test.tsx` checks the client asks
the loop check before a placing export, sends nothing on a refusal, asks
about every shown body for an export of all of them, and does not ask for
a sketch's DXF.

## Loops the solver declines (#2892)

A loop the solver declines (`loop:unsupported`: spatial loops,
ground-induced closures, joint kinds outside the planar envelope, loops
sharing a coupled follower) is never solved, so its joints keep whatever
values they are given. Slice 4's outputs left such loops as on `main`. They
now take the refusal route: a declined loop is **open** when its closing
joints do not line up, measured in full 3D through the tree solve
(`assemblyLoopClosureGaps`, which works for any joint kind) against the
solver's own acceptance tolerance (0.001 mm and 1e-5 rad per closing
joint). A declined loop built closed, or carried as a whole by a joint off
it, is not open, so nothing that worked on `main` for it is refused.

- **Which loops are open.** `assemblyLoopReportOpen`
  ([`assembly-loop-study.ts`](../../packages/shared/src/assembly-loop-study.ts))
  takes a block report: a driven loop is open when it does not close, a
  declined one when the gap the report measured is past tolerance.
  `assemblyOpenLoops` lists both, so the rest interference check and
  applying a position refuse a declined open loop with the slice 4
  messages; the message adds the solver's reason ("This loop is not
  solved: …"). Saving a position also checks a declined loop as applying
  the position would leave it, settled through the couplings, so a
  position is never saved that could not be applied.
- **Assemble and export.** `loopJointNote` warns on each joint of a
  declined loop that does not line up ("… Its parts do not line up as they
  stand."), and `openLoopWarnings` lists it. The export gate stays
  Assemble's own warning (option A), so STEP, IGES and the mesh formats are
  refused exactly when Assemble warns, with the same message as a driven
  loop. Saving a position reads the same reports.
- **Interference through motion.** A sweep never sets a declined loop's
  joints together: a joint sweep sets one motion, a study each keyed joint
  on its own. `planAssemblySweep` measures each declined loop (those
  declined at the saved values) at every evenly spaced position, posed
  with the motion's own values and drivers, and refuses the sweep at the
  first position where it does not line up (a study names the time).
  `runAssemblySweep` asks the same of every refinement position before it
  is checked (`assemblySweepLoopRefusal`): a declined loop can line up at
  two planned positions and be open between them, and that pose is never
  checked; the sweep fails, naming the loop.
- **Parts pinned to another row.** Only a build of that row says what
  it shows of the part (a suppressed feature can pass its input body
  through, a Show cell can hide it), so the main thread counts such a part
  present and judges a loop through it as stored, driven or declined. When
  a loop refuses the rest check or a sweep only through such parts
  (leaving them all out lifts it, `rowsDecide`), Check and Sweep first ask
  the worker to build their rows and resolve the parts at no position
  (`assemblyRowLeftOutParts`); the worker names the parts whose row shows
  no body (`leftOut`), never one it shows without exact solids (a mesh
  reference). Those are missing, as Assemble draws them, and the loop is
  judged again without them; it is refused only if it is still open. A
  build that was not clean leaves every part present, so the check is
  never run on an open pose. A sweep takes the rest check's verdicts for
  the pairs it leaves at rest only when both left out the same parts
  (#2914).
- **Keying.** Every edit of a study's keys in the timeline (Key pose, Key
  at playhead, a key's value, moving or deleting a key) asks
  `studyKeyLoopRefusal`. When it changes any key of a declined loop's motions,
  the loop is checked at every key time of those motions, before and
  after the edit, and the edit is refused when the loop is open at one of
  them where it was closed before. Keys are matched by motion, not by
  their track's place. A study is not given an open pose as a key, as a
  position is not saved open. A key off the loop is not refused, and a
  study made open before #2892 can be repaired one key or track at a time. Add animation keys the shown pose without this
  check, as on `main`.
- **Animation export.** A study can still interpolate a declined loop
  open between keys that each line up (a crank keyed alone through a full
  turn). `encodeStudy` asks `studyDeclinedLoopRefusal`
  ([`loopDrive.ts`](../../apps/web/src/lib/assembly/loopDrive.ts)) for
  every frame time before it draws any, measuring each declined loop at
  the frame pose with the sweep's check and tolerance, and refuses the
  export at the first open frame, naming the loop and the time (#2909).
  Times between frames are not shown, so they are not checked.
- **Not in this change.** Playback of such a study still shows those
  frames, as on `main`; its interference sweep and its export are refused.

Tests: `apps/web/src/lib/assembly/loopDrive.test.ts`, "loops the solver
declines (#2892)": a cylindrical-pin four-bar, built closed and with its
tie 5° off, for Assemble's warning, export, the rest check, a joint sweep
and a study sweep (and an arm swept off the loop), positions saved and
applied, and a key refused and kept, also from the timeline. The option A
matrix has an open and a closed declined block, and the bypass case is
refused while its declined block is open and exported once built closed.
