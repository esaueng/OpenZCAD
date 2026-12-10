---
row: AS09
---

An assembly export no longer refuses, as open, a loop through a part
pinned to another row when neither the model nor a clean build of that
row shows a body for it: the writer's solve leaves the part out, as
Assemble's does (`AssemblyRowDraw.leftOut`), and an export placing a part
of an assembly with joints builds such a part's row to know, so the file
holds the chain Assemble draws. A pinned part whose body the model shows
stays in both solves (its mesh only hidden), and a stand-in row leaves its
part in (`test/assembly-export-open-loop.test.ts`, #3045).
