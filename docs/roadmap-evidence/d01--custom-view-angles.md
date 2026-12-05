---
row: D01
---

Custom view angles (schema v171, built on v170). A drawing view can look
along any direction: New view offers "Custom: current 3D view", which reads
the Build camera's direction and roll, and "Custom: typed angles" (azimuth
from the front toward the right side, elevation above the XY plane). The view
stores its frame exactly (`customFrame`: unit direction of sight and
page-right, square, page-up `x × direction`) and keeps the `iso` orientation,
so it is a base view from which nothing is projected, cut, detailed or seen
square. Validation and the tools refuse those by name. Its properties edit
azimuth, elevation and roll or match the 3D view again, one undo step each.
Azimuth 0/90 and elevation 0/±90 reproduce the named frames. The editor labels
it Custom. It projects through the same worker path as auxiliary views, with
visible and hidden edges. Dimensions follow the D02 per-reference rules that
auxiliary views use: true size where parallel to the view, otherwise refused (horizontal and vertical spans too, since its page axes are no model axes)
as foreshortened. Turning the view re-judges them, and auto-dimensioning and
the audit pass over it as an own-frame view. Older schemas refuse it in the
document, edit history and commands. Evidence:
`test/drawing-custom-views.test.ts` (named frames from angles and back, camera
frames, a unit cube at azimuth 30° and elevation 20° projecting its nine
visible and three hidden edges to written-out page coordinates, persistence,
undo, redo, replay and the v171 fence, refusals, true-length and
foreshortened dimensions before and after a turn, and PDF export) and
`test/e2e/drawing-custom-views.spec.ts` (from the camera after Top view,
then typed angles, turn, undo and redo, reload and PDF export). Remaining:
details and projected children of a custom view, exact silhouettes (Remus
ask, ZC-145) and drawings on share links.
