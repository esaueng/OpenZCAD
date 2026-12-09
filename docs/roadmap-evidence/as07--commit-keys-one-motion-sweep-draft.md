---
row: AS07
---

Committing one joint motion's value in a motion study keys only that motion (#2958): `keyPoseAt` leaves a motion nobody moved that comes back as the study shows it, so a key a limit holds short of (80° shown at a 40° limit) is no longer rewritten to the limit when a neighbouring motion is typed or dragged; and a value typed during an Animate sweep that moves the joint pauses the sweep on the frame it shows, so the next frame no longer drops the draft before Enter (#2957) (`motionStudy.test.ts`, `AssemblyStudyFieldScrub.test.tsx`).
