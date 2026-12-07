---
row: AS03
---

A part pinned to another configuration row is listed in the BOM, on screen and in the CSV, as its own row's build shows it, the same decision Assemble draws from (`assemblyRowDrawnParts`), never as the active row builds it (#2390): ready and named when its row builds it though the active row suppresses it, Missing when its row suppresses it though the active row builds it, never counted with another row's copies (a standard part still rolls up by designation), and the CSV waits while its row is still being built (`test/assembly-bom-configurations.test.ts`, `AssemblyPanel.test.tsx`, `componentRowDraw.test.ts`).
