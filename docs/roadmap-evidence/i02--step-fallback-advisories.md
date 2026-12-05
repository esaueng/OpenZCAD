---
row: I02
---

Every body from a flat STEP fallback carries the structure-read advisory.
Diagnostics keeps one row per import while any of its bodies remain, including
after the first body is deleted. Repeated imports of the same STEP source get
separate rows, and older documents retain their first-body advisory
(`stepImportRun.test.ts`, `step-multi-body-import.test.ts`).
