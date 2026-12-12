---
row: W02
---

A rolled-back history keeps its checkpoint schedule, terminal-offset result
pair and persisted-session seed at the rollback marker, and the paused tail no
longer counts against the replay-work budget. Drag frames, the release check
and the commit broadcast of a direct edit at the marker restore the history
before the insertion point instead of a sparse checkpoint far behind it, and
the first check after a reopen no longer replays the whole history. Full
rebuilds name their replay reason, and the face-drag trace and direct-edit
outcome carry restored/replayed/total counts
(`test/rollback-marker-checkpoint.test.ts`; opt-in
`test/perf/appended-offset-validation.test.ts`, about 60 appended offsets
checked in under 2 s).
