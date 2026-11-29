---
row: M01
---

Hole tables list every bore the view sees (#2092, #2170, #2081). A table
used to list only cylinders whose face lineage named a native Hole, and
dropped every other bore without saying so. It now keeps that path, the
hole's callout and its row format, for bores a hole's name proves, and
reads every other cylinder down the view's axis from its geometry: the
concave cylinders about one axis of one body (their triangles face into
the axis, or the kernel proved a through hole) that go round at least
three quarters of a turn are one hole. Such a hole is sized by its
narrowest cylinder, `THRU` unless something closes its far end within a
radius of it (`Ø4.8 × 4 DEEP`), with `CBORE Ø × depth DEEP` where one wider
cylinder opens onto it, as the Diameter tool writes a counterbore. Bosses,
blends and slot ends (less than half a turn) are not holes. A modeled
thread's crests and roots, which name no hole, are one bore. It takes the
callout of the hole another of its faces still names, or else of the
modeled tapped hole whose drill and major diameter it matches, when every
such hole calls it out alike. A cosmetic and a modeled thread of one size
share a letter. A bore the table still cannot read (between half and three
quarters of a turn, or one whose sense the mesh cannot show) is counted:
placing the table says how many it leaves out, and a table that can read
none breaks with a reason that says another view will not help, not with
the advice to look into the holes. Read with no callout lookup, as
Auto-dimension and the assistant read a sheet, native bores are measured
too. Evidence: `test/hole-tables.test.ts`, on the pinned kernel: a
cylinder flange with six Ø7.4 cut-extruded bores repeated by a circular
feature pattern and a native Ø5 hole, read as A1 `Ø5 THRU` and B1–B6
`Ø7.4 THRU` with the flange's outside left out; a 54 × 36 × 8 plate with a
Ø4 hole and two cosmetic 1/4-20 taps, whose X15 Y22 hole is switched to a
modeled thread, still reading A1 31/27 `Ø4 THRU`, B1 15/22 and B2 38/13
`1/4-20 UNC THRU`, with no refusal for a fresh table; a STEP export of a
plate with two Ø6.6 holes, a Ø4.8 blind hole and a counterbored Ø8,
re-imported, read as A1 `Ø4.8 × 4 DEEP`, B1/B2 `Ø6.6 THRU` and C1
`Ø8 THRU, CBORE Ø14 × 3 DEEP`, and broken as before in the front view;
synthetic meshes for a boss, a quarter-turn blend and a two-thirds-turn
bore, which is counted, named at placement, and breaks a table with
nothing else to list. All five fail on the previous detection.
Review round 2: coaxial pieces are one hole only where they follow on from
each other along the axis, so two blind bores with solid between them are
two (a 12 plate's Ø6 × 3 from the top reads `Ø6 × 3 DEEP` from the top and
`Ø6 × 4 DEEP` from below); an end is open where nothing of the bore's own
body closes it, so a separate plate behind a through bore no longer makes
it blind; a geometric hole's depth runs from its entry face, as a hole's
callout reads it (`Ø6 × 9 DEEP, CBORE Ø10 × 3 DEEP`), and a cone opening
at the entry is called out `CSK Ø12 × 90°`; a modeled thread takes the
callout of the tapped hole whose axis (`HoleCalloutLookup.holeAxis`, read
from the entry face as the builder places it) is its own, so 1/4-20 taps
threaded 5 and 8 deep keep their own lengths, and taps it cannot tell
apart leave the bore unread rather than a bare drill; a hole table's cells
are never cut short on the sheet. Each case fails on the round-1 head
(`test/hole-tables.test.ts`, the drawn text read from the table's layout).
Review round 3: an end of a geometric bore is closed only by a face of its
own that meets its rim there and turns back into it (a floor, a drill
point), read from the topology, so a Ø6 bore through a bracket's lower
flange under a 1 mm air gap reads `Ø6 THRU`; a modeled thread takes only a
hole of the body that owns it (`bodyPiecesAfter`), its axis carried
through that body's later in-place Moves (`HoleCalloutLookup.holePlacement`),
so a tap moved under another plate's keeps its own `× 5 DEEP`, and a bore
no hole of its own body explains is unread, never another body's callout.
Review round 4: a cone past a bore's end closes it only where the face runs
to its apex (a drill point); a cone cut off short closes it only where
what it opens onto turns back into the bore, so a Ø6 bore tapering to an
open Ø4 exit reads `Ø6 THRU` and a drill point inside the plate still
reads `Ø6 × 8 DEEP`; a body a Mirror or a Move's copy makes of a body that
owns a hole owns it too, placed through that reflection or copy, so a
copied plate keeps `1/4-20 UNC × 5 DEEP, Ø5.11 THRU` and a mirrored one
reads it `LH`, its thread turned by the mirror.
Review round 5: each place a hole's bore stands in a body carries its own
thread hand, so a plate joined to its mirror holds each tap right-handed
on one side and `LH` on the other, every bore held to its place by axis;
where no axis holds a bore, right- and left-handed callouts are told apart
and the bore is unread rather than guessed. The copy walk now reads the
history up to each Mirror or copy alone.
