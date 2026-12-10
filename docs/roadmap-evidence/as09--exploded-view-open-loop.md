---
row: AS09
---

Drawing exploded views refuse a loop that does not close at the stored
joint values, as export, interference and saved positions do, instead of
drawing it open: `assemblyExplodedOpenLoop` solves as
`assemblyExplodedMatrices` does, and Draw's exploded-view refusal (toggle,
projection, Update and sheet export) names the loop for any view that draws
a part (`loopDrive.test.ts`, `DrawingWorkspace.staleAssembly.test.tsx`, #2893).
