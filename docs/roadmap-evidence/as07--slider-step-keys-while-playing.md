---
row: AS07
---

A joint slider step taken while a study plays is keyed at the time it was taken (#2985). The step pauses the study on the frame it shows, as typing does, and builds on the study's pose there, so the other parts stay where the study shows them. The timeline no longer shows the study's pose over the step when playback ends before the step's key-up or pointer-up commits it. Covered by an arrow-key step, a click on the track, and a second keyed part (`AssemblyStudyFieldScrub.test.tsx`).
