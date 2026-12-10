---
row: AS09
---

An assembly export no longer poses parts through a part pinned to a row
that shows nothing for it: the writer's solve leaves such a part out, as
Assemble does (`AssemblyRowDraw.leftOut`), and an export placing a part
of an assembly with joints builds every pinned row to know, so the file
holds the chain Assemble draws rather than a joint written open or a
refusal; a pinned part whose row builds it still closes its loop and is
refused while open (`test/assembly-export-open-loop.test.ts`, #3045).
