---
row: AS07
---

A joint slider step taken while a study plays is keyed at the time it was taken (#2985). The step pauses the study on the frame it shows, as typing does, and builds on the study's pose there, so every other part stays where the study shows it and no pose an Animate sweep left behind is keyed with it. The timeline no longer shows the study's pose over a step that paused playback before its key-up or pointer-up commits it; playback that ends any other way (Pause, a viewport drag, a Once study's end) still shows the study. Covered by an arrow-key step, a click on the track, a second keyed part, a step before the study's first frame after Animate, and a drag that stops playback (`AssemblyStudyFieldScrub.test.tsx`).
