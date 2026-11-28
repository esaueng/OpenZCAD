---
row: I04
---

STEP and IGES scope with mesh references (#2102, #2097): an all-bodies
STEP or IGES export with one visible mesh reference wrote nothing, and a
project of mesh references alone offered both commands only to refuse them.
`apps/web/src/lib/exactExportScope.ts` now splits the shared export scope.
STEP and IGES write every exact solid, leave each mesh reference out and
name it before the export (the STEP scope label reads `exact bodies (2, 1
mesh reference left out)`, and the titles name the reference) and after it
(status line, activity card in the warning tone). A scope of mesh references
alone disables STEP and IGES in the File menu, palette, Tweak rail and
compact tray, and says to export them as STL from Export mesh…, which stays
available. Another configuration row's STEP or IGES splits the row's
kernel-listed bodies the same way in the worker. The kernel's refusal of a
mesh reference passed to an exact writer is unchanged.
`test/step-iges-mesh-reference-scope.test.ts` exports two exact solids beside
a reference through STEP and IGES, an exact selection beside a visible
reference, a references-only project and a row export;
`test/e2e/step-iges-mesh-reference-scope.spec.ts` checks the File menu state
and the downloaded STEP.
