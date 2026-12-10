---
row: AS09
---

Animation export refuses a study that interpolates a loop the solver declines open between keys that each line up (#2909): `encodeStudy` (`apps/web/src/lib/motionExport/animationExport.ts`) asks `studyDeclinedLoopRefusal` (`apps/web/src/lib/assembly/loopDrive.ts`) at every frame time before drawing any, with the interference sweep's check (`assemblyLoopOpenAt`, 0.001 mm and 1e-5 rad), naming the loop and the first open frame's time. Test: a crank keyed alone through a full turn of the cylindrical-pin four-bar refused at 0.10 s with no frame drawn, an arm study off the closed loop drawn, and a frame drawn in the same loop context it was checked in, a coupling from a part not built dropped as the viewport drops it (`apps/web/src/lib/assembly/loopDrive.test.ts`, "loops the solver declines (#2892)"). Playback still shows such frames.
