---
row: AS09
---

A stop that runs out of its step budget while the pose conditions worse is no longer called `loop:singular` when the requested value is reachable (#2813): a look-ahead of up to 16 further continuation steps (`LOOP_MAX_PROBE_STEPS`, poses never kept) calls it singular only when it ends at a fold before the value, otherwise `loop:budget`, and the next sample carries on. Tests: a 10/12/60/60 mm four-bar driven 120° → 220° and a 60/8.4/5.6/58 mm one driven to 13.4° and 13.48° (fold at about 13.489°) stop as budget and reach the value on later samples against the circle-intersection oracle; 13.47° stays budget while 13.5° and 20° stay singular with the default four steps (`test/assembly-loop-solver.test.ts`, "#2813").
