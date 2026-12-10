---
row: M16
---

The stale-projection trace reads each body as it stands at the sketch that
links it, in both the STEP/IGES/layout note and the flat-pattern refusal, so a
later in-place Move no longer renames what an earlier sketch reads (#3101), and
a refusal names a body the note also counts stale by the note's sketch for it:
a sheet bent on a copy of a Loft is refused for the sketch the note names the
copy for. What either trace counts is unchanged (#2971)
(`sheet-metal-flat-pattern-source.test.ts`).
