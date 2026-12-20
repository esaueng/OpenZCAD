---
row: AS07
---

A track's value at the playhead reads what the joint is solved to in the pose the parts show, not the raw interpolation. A limit tightened after keying holds the joint at "at max"/"at min", and a loop's reach or a coupled part's limit reads "held"; the tooltip and accessible text name the requested value, and the authored keys stay as they were. Couplings through a stale part hold nothing, as in the viewport, and an undropped key drag claims no hold (#2155, `trackReadouts`) (`motionTrackReadout.test.ts`, `MotionStudyTimeline.test.tsx`, `loopDrive.test.ts`).
