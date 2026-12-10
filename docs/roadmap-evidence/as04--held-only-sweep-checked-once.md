---
row: AS04
---

A sweep of a motion that moves no pair and only holds parts away from rest
reports the one position it checked (#3057): `summarizeAssemblySweep` counts
the positions the check ran at and marks the report `heldOnly`, so the
caption says the parts were checked once instead of "Sampled: 25 positions",
the headline and status say "checked once", and a lone undecided held or
rest pair is said to be undecided where the motion holds or leaves it, not
at 25 positions. Evidence: `test/assembly-interference-sweep.test.ts`,
`interferenceUi.test.ts` and `AssemblyInterferenceSection.test.tsx`.
