---
row: L01
---

A tab asking for a project whose owner tab could not write its pending edits
to this device is told the save failed and sent back to that tab, instead of
being told the owner is finishing a save and to try again; a busy owner keeps
the wait-and-retry notice (#2151). Regression coverage in
`apps/web/src/lib/projectTabHandoff.test.ts` and the `@ci-smoke` case in
`test/e2e/local-save-departure.spec.ts`.
