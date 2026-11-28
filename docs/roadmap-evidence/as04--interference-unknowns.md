---
row: AS04
---

Interference results never read as clear unless every pair was decided
clear. A part whose own Configuration names another row than the model's
active one is checked as that row builds it, the geometry Assemble draws
(`assemblyRowDrawnParts`), in both the static check and the sweep: the
adapter builds each such row exactly, carries the part's solids into the
check, and the report names the row beside the part ("Plate (Wide)"). So a
Wide part in a Narrow model reports its 72 mm³ overlap instead of a false
clearance, a Narrow part in a Wide model its gap instead of a false overlap,
a part only its own row builds is checked rather than listed as having no
geometry, a part whose row shows no body is listed as nothing to check, and
a part whose row cannot be built leaves each of its pairs Unknown with the
row named; the document's active row is never changed (#2388). The sweep's
summary line and status message count the pairs that could not be decided
(and at how many of their positions) and the parts with no geometry beside
the overlaps, so a pair Unknown at every sample no longer reads "No overlap
at the 37 positions checked"; a planned position the check returned no
verdict for is Unknown rather than silently clear, and a part with no pose
along the motion is listed (#2183). The static check says which pose it
read: every summary names the rest position (the saved joint values), and
while a study, a scrub or a sweep's Show poses the view elsewhere it says
the view shows another position that the check does not cover (#2154); the
exploded view's offsets count as another position too. A pair a motion
holds in one relative pose is left to the static check only when that pose
is its rest pose: held anywhere else (a study keying two parts to one place
for its whole length), it is checked there once and the verdict stands for
the whole motion, so the sweep no longer reads "No overlap" over parts that
coincide throughout. A refinement the check does not answer is recorded as
Unknown and never asked for again; a pair's details keep the reason it is
Unknown (the configuration row and part that could not be built); a check
that returns after its inputs changed posts that it is out of date instead
of its summary; and one sweep's requests share its builds of the named
configuration rows (one build per row, not one per request).
Whether a pair is held is read from the motion's definition (the swept
joint, each study track whose keys differ, and what is coupled to them),
never from sampled poses or a pose tolerance; a coupled group moves exactly
when the member the solver leads it from (`couplingGroupLead`, the first
study track in the group) moves, so a varying later track in a group whose
leading track is constant plans the group as static, so a study that enters and
leaves a clash between two samples, or moves a part 0.0008 mm at
1,000,010 mm, is swept at every position. The sweep accounts for every
pair: one the motion leaves at rest takes a current static result's verdict
and is otherwise listed as not checked, never summed up as "No overlap". A
result's staleness key carries a hash of the model's content, so a model
replaced at the same document version marks it out of date, and a
fingerprint of the build that shows it (`modelBuildFingerprint`: each
body's faces, volume, exact bounds and consumption), so a rebuild of the
same model to other geometry (a text font landing) does too. A result is
final only when every build it read was clean, the model's and each pinned
configuration row's: the build's own complete record, with what a restored
checkpoint carried, shows no failed or refused feature
(`buildRecordIsClean`), and nothing it built waited on a font face or
import source still to come. Waiting is judged for each feature as it
runs and never taken back, so a text cut that ran without its face keeps
the build waiting (uncached, rebuilt) even when the face loads during a
later feature of the same replay. Anything else is `provisional`: it says "Not
final" (a part still loading, or a feature that did not build), is never
posted or reused as current, and never covers the pairs a sweep leaves at
rest. So a failed Add that passes the bare base through under the part's
id, and a row that replays a failed import behind a checkpoint that
restored another, are not final. A check or sweep starts at once and never
waits for the rows the view draws, with nothing queued behind them: it
reads them once, as they stand when its result is posted, and is not final
when a pinned row on screen was then a stand-in, was refused or had still
to land, so a font or source that never resolves gives "Not final", never
an endless "Checking…". That is decided when the result is posted and never
again: a row landing afterwards does not promote the earlier result, and a
sweep does not take it for the pairs it leaves at rest, until it is checked
again (the adapter replays a row's stored profile where Assemble solves the
sketch first, so a boss stored at 30 mm and solved to 45 mm can clear a
stop in the check and overlap it on screen; making the two builds agree is
#2464). A stand-in the view drew says a part was still loading only when
its build ran without a font or an imported file
(`GeometryReadyState.waiting`); a feature that failed with nothing still to
come asks for a fix, as the check's own `unbuilt` does. A row the view
built as a stand-in is built again when a text face lands, the model
rebuilds or a check is asked for, and a row build under way is never
stopped for that. A coupled group
whose leading motion's own limit holds it at one value for its whole track
is planned as standing still, as the solver poses it; a limit of no width
holds it wherever its keys lie. A check that returns after
Assemble was left posts nothing. The adapter holds a sweep's row solids
under that content hash, never holds a provisional row, reads a held row by
its key again after every build it awaits (so two interleaved requests of
one sweep for two models never take each other's rows), drops them before
another sweep builds, and keeps them within 64 MiB.
Regression: `test/assembly-interference-configurations.test.ts` (real
kernel: both false-result controls, the suppressed and unbuildable rows, the
sweep, one row build across five requests, the unbuilt row's reason, a text
part whose font lands between two requests, and two interleaved requests for
two models), `test/assembly-interference-clean-builds.test.ts` (real
kernel: a failed Add passed through, whose preview is not waiting, and a
row replaying a missing import past a restored checkpoint), `test/model-content-hash.test.ts`,
`test/assembly-interference-sweep.test.ts` (the 37-sample Unknown
pair with its all-clear control, unanswered positions and refinements, a
rest pose clear of a 2,400 mm³ clash at a study's playhead, and carriers a
study holds coincident for its whole length, a coupled group led by a
constant track, one whose lead its own limit holds, and a limit of no
width), `test/text-kernel-build.test.ts` (a face landing while a later
feature builds, and a preview built without its face waiting),
`packages/kernel-adapter/src/exact-body-clash.test.ts`,
`apps/web/src/lib/assembly/interferenceUi.test.ts`,
`apps/web/src/lib/assembly/assemblyView.test.ts`,
`apps/web/src/lib/configurationRowGeometry.test.ts`,
`apps/web/src/components/assembly/AssemblyInterferenceSection.test.tsx` and
`apps/web/src/components/assembly/AssemblyInterferenceRows.test.tsx` (a
check beside a stand-in, a refused or a never-landing row is not final and
never waits; it stays not final, and uncovered for a sweep's rest pairs,
after the row lands; a failed-feature stand-in asks for a fix; Check never
stops a row build under way; a sweep runs at once for the motion picked).
