---
row: I03
---

The conversion preflight re-attaches kept Measure rows between its source and verified converted builds, lists each row that would turn Unresolved before converting, and keeps the re-attached rows when the conversion applies, so Boolean-result rows no longer depend on cached old-unit bodies (#2361; `test/measurement-conversion-check.test.ts`, `ConvertUnitsDialog.test.tsx`, `unitsConversionRun.test.ts`, `unitsConversionWorker.test.ts`).
