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
Large's STEP and IGES, an assembled export of the model writes a part
pinned to Large at 45 too (from that row's own build, under the model's
body), and a part pinned to Large overlaps a stop at 45 instead of reading
as clear. Its result is typed: built, a stand-in, or
failed with the reason, and a failed row carries no geometry, so no caller
can read the model's geometry in its place. A pinned row that cannot be
applied, whose sketch does not settle, or in which a linked sheet cannot be
solved against the row's moved edge has failed. Any part in an export's or
a check's scope pinned to a failed row refuses the whole STEP, IGES, mesh
export, Insert Project, interference check or sweep, naming each part, its
row and the reason; nothing is dropped or written from the active row. A
part is in scope by every body that depends on its body, by the walk the
app validates edits with (`bodyDependents` over `affectedFeatureTargets`,
now in document-core): a union whichever operand it was, tools kept or
consumed, a copy, mirror, pattern or split of it, a sketch on its face or a
datum on it, and what reads a linked projection of it; an unlinked
projection is not a dependent. Assemble's own resolver decides which body a
part is drawn as, and its placement. Scope and
visibility come first: a part outside the export, or one the model and the
row both hide, does not refuse it, and a sketch the row suppresses is not
solved, as the build skips it. A named export of a failed row, STEP, IGES or
mesh, is refused with the same reason. Insert Project of a project that
pins no part to another row is unchanged. A feature that fails in a row that otherwise builds is
named by the export's failure reader, as on the active row. An exact kernel
created without the row solve builds no other row. A sketch solver that
throws twice, before a build or while the rebuild solves a linked sheet,
refuses the export as transient instead of writing the active row; a sweep
never keeps that row, and nothing is checkpointed from the faulted feature
on. Each row's solve is held per model and row, so a plan and its file
solve it once, and a re-solved pattern clones the document once per sketch,
not once per instance. A row no sketch depends on builds as before (#2464,
`configuration-row-shared-build.test.ts`).
