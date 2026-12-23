---
row: AS02
---

A joint slider reaches both limits when they fall between its steps (#2180): the range input's ends widen to whole steps from zero, and landing on either end sets the exact limit, so a rack-and-pinion's −32.398…43 mm Rack slide ends at 43 mm, not 42.902 mm. Steps between keep their size. Test: Distance and Angle limits off the step grid, End and Home committed as the exact limits (`AssemblyPanel.test.tsx`), and the track helpers (`assemblyUi.test.ts`).
