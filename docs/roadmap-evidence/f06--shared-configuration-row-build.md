---
row: F06
---

A configuration row beside the active one is built by one function
wherever it is read (`buildConfigurationRowWith`): Assemble's viewport, a
STEP, IGES or mesh export's named and pinned rows, and an interference
check's and sweep's pinned rows. It applies the row, solves the sketches
the row's parameter values drive, then builds, so an export or a check no
longer reads the active row's stored sketch geometry for another row: a
boss stored at x = 30 that solves to x = 45 in Large is written at 45 in
Large's STEP and IGES, and a part pinned to Large overlaps a stop at 45
instead of reading as clear. A pinned row whose sketch does not settle is
a failed row in all three: Assemble draws the part as the model has it,
the check leaves its pairs Unknown and its report not final, and an
export never writes the model's geometry for the part. With a failure
reader it leaves the part out and names it by the sketch; without one it
refuses. Scope and visibility come first: a part outside the export, or
one the row hides, is neither named nor refused for its row's failure, and
a sketch the row suppresses is not solved, as the build skips it. A named export of that row is refused with the sketch's reason.
A row that cannot be applied at all is still drawn and written as the
model has it, as #2445 decided. So is a row in which a linked sheet cannot be
solved against the row's moved edge; any other failed feature is named by
the export's failure reader, as on the active row. An exact kernel created
without the row solve builds no other row, and Insert Project reads the
model through the same failure reader as the export, so it leaves out and
names a part its pinned row failed to build, and every mesh reference it
leaves out, read where its part draws it (one only a pinned row shows is
named; one its pinned row hides is not). A sketch solver that throws
twice, before a build or while the rebuild solves a linked sheet, refuses
the export as transient instead of writing the active row; a sweep never
keeps that row, and nothing is checkpointed from the faulted feature on.
Each row's solve is held per model and row,
so a plan and its file solve it once, and a re-solved pattern clones the
document once per sketch, not once per instance. A row no sketch depends on
builds as before (#2464, `configuration-row-shared-build.test.ts`).
