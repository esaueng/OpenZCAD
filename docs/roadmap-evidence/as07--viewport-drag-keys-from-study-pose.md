---
row: AS07
---

A viewport drag that stops a playing study, or the player's preview, while a study is open builds on the study's pose at the playhead instead of the rest pose (#3034). A drag on one of a joint's motions no longer keys its other motions back to their saved values, and a ball turn's drag axis is read where the study shows it, so a turn the user sees face-on no longer reports Edge-on. A playing study pauses on the frame it shows, as a slider step does (#2985), so the timeline keeps the drag shown until its release keys it. Covered by a tilted ball dragged during playback and a ball turned 90° by the study dragged on Turn Y (`assemblyViewport.test.ts`).
