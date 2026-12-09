---
row: AS07
---

A joint value typed but not committed is keyed at the time it was typed when the playhead moves (#2835): the timeline commits a focused field outside it before a ruler or lane press, a scrub drag, a touch tap, Back to start or Play moves the playhead, so one-key and two-key tracks both key the draft at the old time instead of keying it at the new time or dropping it, and typing a value while the study plays pauses it so the clock cannot run on before the value commits (`AssemblyStudyFieldScrub.test.tsx`).
