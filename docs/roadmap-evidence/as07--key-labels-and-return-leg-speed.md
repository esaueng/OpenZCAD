---
row: AS07
---

Key buttons name their times to the decimal that sets them apart, so keys a shortened duration packs 1 ms apart read "0.998 s", "0.999 s" and "1.00 s" instead of all reading "1.00 s" (#2295, `formatKeyTime`). Changing speed while a study plays keeps its clock's phase instead of restarting from the shown time, so Back and forth keeps heading back on its return leg at the new rate (#2296, `assemblyRuntime.setStudySpeed`) (`MotionStudyTimeline.test.tsx`, `motionStudy.test.ts`).
