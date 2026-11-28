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

Review follow-up: every STEP and IGES entry point now reads the row its
export writes. A mesh reference an Assemble part draws from another row is
classified by that row's built body (`scopedMeshReference`), so it is left
out and named instead of tripping the pinned-row refusal, which still
covers pinned exact bodies. With View on another row, the File menu,
palette and compact IGES take that row's split (`exactRowExportScope`);
the configuration selector's STEP option does the same per row. The worker
returns the body count it wrote, so another row's file is counted as that
row's. The palette's Export STEP and the compact File rows name the
references left out before the export. The macOS native File menu has no
enable mechanism, so its Export STEP… states the same reason when chosen.

Round 4: STEP and IGES now take their scope from the same per-row
selection the exporter makes. App builds every row an assembly part pins
(`exactExportRowsToBuild`, the kernel's `assemblyExportRowIds`) in every
workspace, not only the rows Assemble or a waiting mesh import names, so
the scope outside Assemble drops what a pinned row hides, as the file
does. While a pinned row in scope is still building, STEP and IGES wait
for it and say so; a row that failed to build disables them with the
row's name and its error, instead of waiting forever. Each configuration
row's STEP option is now gated like the File menu and palette
(`exactExportReasonFor`), so an active row that shows no body is off there
too. The root test covers a scan pinned to one row beside a box pinned to
a row that hides it, and a failed row; the e2e spec checks that case in
Assemble and Build, and the active row's selector STEP with no body shown.

Round 5: the controls no longer predict what the exporter writes; they
read the exporter's own plan. The kernel adapter has one plan for a STEP or
IGES export of a document and a target row (`planExactExport`, in
`packages/kernel-adapter/src/exact.ts` with its types and sentences in
`exact-export-plan.ts`): the bodies to write, the mesh references left out
by name, and the refusal. It applies another row itself and refuses a row
that cannot be applied or built with that row's error; for the active row
it builds every row a part in scope pins and drops a pin whose row cannot
be applied, as the exporter always did, so that part is written as the
model has it; a pinned mesh reference is left out and named, a pinned
exact body refuses the file, and an empty scope asks for a body to show.
The STEP and IGES exporters (`exportExact`, which every worker STEP and
IGES export now calls) write that plan from the same build they read it
in, so a plan and its file cannot differ. The app reads the plan through
the worker on demand (`useExactExportPlans`): while the File menu, the
palette, the compact project sheet or a row's export selector is open,
debounced, and again at the click; cached by project, document content,
row and scope, with row ids kept as opaque values. A plan or refusal is
shown only for the document state it was read for. While a plan is read
the control says "Checking…"; before any entry point opens it is offered
and the click reads the plan. The round-3/4 background build of every
pinned row on every edit is gone: rows are built only for View and
Assemble (`displayedConfigurationRowIds`), and that row cache no longer
joins row ids into one string or keeps an error past the state it was
made for. Tests: `test/step-iges-mesh-reference-scope.test.ts` checks plan
and file agree for every case, including a pin to a row with an undefined
name (both write the active box), that row's own export (refused with its
error) and a row id holding a newline; `useExactExportPlans.test.ts`
counts no plan reads across edits of a 99-pin model with nothing open and
never shows a stale refusal; `configurationRowGeometry.test.ts` counts no
row builds outside View and Assemble; the e2e spec adds the failing-pin
case.
