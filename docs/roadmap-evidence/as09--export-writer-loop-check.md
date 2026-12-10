---
row: AS09
---

STEP, IGES and the mesh formats check an assembly's loops in the exact
writer, against the parts it places (`exportAssemblyPlacements` asks
`exportOpenLoopRefusal`, loaded in its own chunk before an export build),
and refuse a loop that would be written open with Assemble's message:
a part the writer rebuilds, another row's export and a part placed from
its pinned row or, when chosen, from the active row included, checked on
the solve that places them; a part pinned to a row the file leaves out
counts only through closing joints between parts the file may hold (`test/assembly-export-open-loop.test.ts`, #2898).
