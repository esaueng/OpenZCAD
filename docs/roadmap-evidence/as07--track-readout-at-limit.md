---
row: AS07
---

A track's value at the playhead reads what the joint is solved to, not the raw interpolation: when a limit tightened after keying holds the joint short of its keys, the row reads the solved value with "at max" or "at min", its tooltip and accessible text name the requested value, and the authored keys stay as they were (#2155, `trackReadouts`) (`motionTrackReadout.test.ts`, `MotionStudyTimeline.test.tsx`).
