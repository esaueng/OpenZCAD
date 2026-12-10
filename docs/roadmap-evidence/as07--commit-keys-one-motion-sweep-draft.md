---
row: AS07
---

Committing one joint motion's value in a motion study keys only that motion (#2958): `keyPoseAt` leaves a motion nobody moved that comes back as the study shows it, and the joint's controls start its other motions from the study's pose at the playhead (loops closed), so a key a limit holds short of (80° shown at a 40° limit) is no longer rewritten to the limit. A value typed during an Animate sweep is kept over the frames that play on and committing it stops the sweep, saving the joint's other motions where they rest rather than where the sweep showed them (#2957) (`motionStudy.test.ts`, `AssemblyStudyFieldScrub.test.tsx`, `coupledDrive.test.tsx`, `loopDrive.test.ts`).
