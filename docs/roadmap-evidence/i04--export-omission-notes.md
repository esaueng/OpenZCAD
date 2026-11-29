---
row: I04
---

Exports name what they leave out or write from retained geometry (#2254,
#2255, #2205). A new-body feature that fails to rebuild leaves no body on
screen, so the failed-history guard had nothing to withhold and STEP wrote the
rest of the model as "Exported 1 body": the export scope now counts it ("1 of
2 bodies") and the File note, status line and a warning-toned activity card
name the body and the failed feature. A solid built from a sketch whose linked
projection is broken still exports, as the model shows it, and every one of
those surfaces names it and the sketch whose last valid geometry it uses. The
command palette, desktop menu and compact controls give the failed-feature
reason when it holds back every body, keeping "Create a body" for an empty
document. `apps/web/src/lib/exportOmissions.ts`;
`test/export-omission-notes.test.ts` covers both cases against the exact
kernel, and `test/e2e/step-in-isolation.spec.ts` checks the palette reason.
Review follow-ups: a body a Move edits in place is still named when its
feature fails (consumption is read from `featureConsumedBodyIds`); the stale
note follows the entities a feature reads
(`apps/web/src/lib/sketchReadProvenance.ts`) and the id a suppressed step
hands the body on under; a configuration row exported on its own is scoped
from its own build (`documentExportBuild`,
`apps/web/src/lib/rowExportScope.ts`), so its file leaves out the body a
failed step stands in for and names what a failure built nothing for
(`test/configuration-row-export-scope.test.ts`,
`test/e2e/configuration-export.spec.ts`); an assembly part whose own row
failed to build it is reported as left out by that failure, not as hidden;
and the CNC cut layout says the same notes when it is saved.
Round 2, on the one kernel export plan (#2456): the plan reads the failures
of the build it writes from through the worker's reader
(`ExactExportPlanOptions.failures`, `exportFailureReader`), leaves out and
counts what they hold back (`ExactExportPlan.failures`), and builds each row
a part is pinned to itself, so STEP, IGES and the cut layout
(`exportCncLayout`) write, count and name one answer and the outcome reads
the scope the worker returns. The cut layout refuses a part pinned to
another row as STEP does, and never says a body it could not lay flat is
also exported. A failed step's stand-in is still withheld after a suppressed
step hands it on, and the stale note follows a projection of a stale solid's
own edges to any depth (`test/export-plan-failures.test.ts`).
Round 3: the failed-history walk follows a sketch's linked projections of an
affected body, by the entities a feature reads (`affectedFeatureTargets`,
`sketchEntitiesFollowing`), so a solid built from a projection of a failed
step's stand-in is left out and named in STEP, IGES, the cut layout and the
row mesh; a body traced through a sketch that projects several stale solids
is named for the projection its feature reads, not the first in the sketch;
and a scope of a mesh reference and a body a failed feature left out says
both reasons in the STEP and IGES refusal and in the cut layout's.
