---
row: U09
---

A History edit of a body command (a Body pattern, a Boolean) no longer
leaves the selection on the inputs it picked while it ran (#2371): once Done
lands, the selection becomes what the feature's History row selects on the
committed model, its rebuilt result or nothing, so the selection readout
sizes the rebuilt pattern rather than the seed body it consumed. Evidence:
`apps/web/src/lib/historyFocus.test.ts` (`committedEditBodySelection`) and
`test/e2e/in-place-history-edit.spec.ts` (#2371 case).
