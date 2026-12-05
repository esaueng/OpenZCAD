---
row: M01
---

Close-out slice: the tapped through-hole thread arrow and a U01 contract
audit of hole handles (no schema change; builds on v170; no kernel change).
#1808 (typed positions from the outer boundary, v150) is merged. The thread
arrow fix: an untouched tapped hole's thread runs the whole bore, which the
arrow now says. On a through hole the chip reads `Thread whole bore`, with
no number, because only the exact build knows the bore's length. The arrow
reaches the body's far side, read from the body's bounding box the way the
build drills through. That reach is only an upper bound where the far side
is not one plane square to the bore, so it places the arrow and is never
shown as a number. A drag or keypad entry stores a length and shows it as
before. It never reads the inactive 10 mm blind depth: an M8 tapped through
a 20 mm plate reads `whole bore` before Done, and Done cuts the same solid
as a 20 mm thread. A blind thread's default is now the bore below its step
(depth minus the counterbore depth, or minus the countersink's cone, as
`holeToolSolids` cuts it), not the full depth. The arrow starts where the
build starts the thread (`holeBoreStart`), so its tip stands where the
thread ends. Evidence: `apps/web/src/lib/inPlace/tools.test.ts` (through
reads `whole bore` and reaches 20 mm; touched it reads and stores its
number; a counterbore through the plate reaches 17 mm; blind counterbore
and countersink defaults of 9 and 8.5 mm with arrow origins at the bore's
start); `apps/web/src/lib/inPlace/edit.test.ts` (an untouched through
thread reopens untouched and writes `tapped: {}` back; a stored length
reopens as the user's); `test/tapped-holes.test.ts` (on the pinned kernel,
an untouched thread cuts exactly what one stored at the whole bore cuts: an
M8 through 20 mm threads 20, under a 90° Ø12.8 countersink it threads 17
through and 9 blind; an untouched through thread on a plate resized from
20 to 30 mm threads 30); `test/e2e/tapped-holes.spec.ts` (`@ci-smoke`: M8
tapped through the 20 mm block, the chip reads `Thread whole bore`, the
arrow stands at 20, and Done stores `tapped: {}`). Audit, each row in the
form handle (contract): the tests that pin it, then its status.
Diameter ball (the rim of the bore the preview cuts; a drag, keypad entry
or History reopen shows and stores one value; Escape and Undo/Redo restore
the stored hole): `test/e2e/hole-handles-contract.spec.ts`; holds.
Standard size (the table sets the diameter, so it has no ball; the hint
reads the table's size in the display unit): `tools.test.ts`,
`hole-handles-contract.spec.ts` (inch display); holds.
Blind depth arrow (the Options entry, the arrow and the stored depth
agree): `hole-handles-contract.spec.ts`; holds.
Thread length, blind, dragged (the stored length is the chip's number):
`test/e2e/tapped-holes.spec.ts`, `edit.test.ts`; holds.
Thread length, blind, untouched (reads the bore below its step):
`tools.test.ts`, `tapped-holes.test.ts`; fixed here (it read the full
depth).
Thread length, through, untouched (no number; the arrow reaches the far
side): `tools.test.ts`, `edit.test.ts`, `tapped-holes.test.ts` and its e2e
case; fixed here (it read 10). The same row holds on a resized plate:
`tapped-holes.test.ts`; holds.
Thread arrow origin under a counterbore or countersink (starts at the
bore's start): `tools.test.ts`; fixed here (it started at the entry face).
Counterbore Ø/depth and countersink Ø/angle chips (step sizes follow the
bore until set; a refused step names its input and keeps the last built
preview): `tools.test.ts`, `hole-handles-contract.spec.ts`; holds.
Typed U/V chips (read where a clicked hole was drilled, measured from the
outer-boundary centroid; drilling or resizing another hole does not move
it): `hole-handles-contract.spec.ts`, `test/hole-outer-anchor.test.ts`;
holds.
Sketch-point positions (each bore on its point; History reopens them as
picks): `test/e2e/hole-points.spec.ts`, `test/hole-points.test.ts`; holds.
Open, found by the audit: a modeled (not cosmetic) tapped hole under a
counterbore is refused by the pinned kernel at any thread length, through
or blind ("Thread did not produce a valid closed solid": the thread cut
leaves the counterbore floor's inner wire wound the wrong way). The
cosmetic form builds. This is a Remus thread-cut defect that needs a kernel
fix. The client contract for it is in place (`holeBoreStart`), but no
committed length can be pinned until the kernel builds it. Not done here:
the exact through-bore length as a number on the arrow, which needs the
exact build to report the threaded bore's length back to the client.
