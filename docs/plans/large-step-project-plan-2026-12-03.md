# Large STEP project plan (3 December 2026)

Roadmap owner: [W01](../../ROADMAP.md#w01). STEP naming: [I02](../../ROADMAP.md#i02).

## Problem

Opening a real project built on one large STEP import takes minutes, and
most of that time shows no model and no useful progress. The project is a
71 MB Shapr3D assembly export with 25 solids and 1,810 faces. Eight of the
solids are small fasteners with modelled helical threads, and the thread
curves hold most of the file's points. The document units are metres.
Once loaded, the project handles well: 60 fps orbit and zoom, and selection
in about 130 ms.

## Evidence

Measured on a local production build of `52657b75` with Remus 2026.1.188 and
Chromium on a desktop Radeon RX 6600, real GPU through ANGLE. Software
rendering (SwiftShader) inflated main-thread stalls more than tenfold, so
those runs were discarded.

| Measure                                      | Result                                      |
| -------------------------------------------- | ------------------------------------------- |
| Cold open: first geometry visible            | 101 s                                       |
| Cold open: input ready                       | 268 s                                       |
| Main-thread long tasks during open           | 37 s in total, longest 16 s                 |
| Reopen on the same device (session restored) | nothing visible until 220 s                 |
| Display mesh                                 | 22.8M triangles, 99.9% from the 8 fasteners |
| Kernel linear memory                         | 2.8 GB (wasm32 ceiling 4 GB)                |
| Worker rebuild, metre document               | 241 s, 4.28 GB peak                         |
| Same rebuild with the units set to mm        | 108 s, 2.27 GB peak, the same volumes       |

Per fastener, in the same solid before and after the import's 1/1000 scale:

| Fastener A (175 faces)                  | mm      | m         |
| --------------------------------------- | ------- | --------- |
| Triangles at the same relative chord    | 100,042 | 3,351,180 |
| Tessellation time                       | 0.67 s  | 4.1 s     |
| `volume(solid, MEASUREMENT_DEFLECTION)` | 0.55 s  | 15.7 s    |

Filed upstream as [Remus #2140](https://github.com/esaueng/remus/issues/2140)
(not scale-invariant) and [Remus #2141](https://github.com/esaueng/remus/issues/2141)
(`MAPPED_ITEM` assemblies).

### After S1 (4 December 2026)

Remeasured on `a62fc47a`, which includes S1 (#2642), the same way and on
the same machine:

| Measure                            | Before                      | After S1                      |
| ---------------------------------- | --------------------------- | ----------------------------- |
| Cold open: first geometry visible  | 101 s                       | 39 s                          |
| Cold open: input ready             | 268 s                       | 77 s                          |
| Main-thread long tasks during open | 37 s in total, longest 16 s | 3.3 s in total, longest 1.1 s |
| Warm reopen: geometry and input    | 220 s                       | 51 s                          |
| Display mesh                       | 22.8M triangles             | 0.62M triangles               |

Orbit, zoom and selection are unchanged (17 ms median frames, about 120 ms
selection). The scene is now far under S2's 3M budget, so S2 is deferred.
What remains is the 38 s between geometry and input (S3), a reopen that
still shows nothing for 51 s, slower than a cold open's first geometry
(S4), and main-thread tasks up to 1.1 s (S5).

### After S3 to S7 (5 December 2026)

Each slice was measured on its own branch build, the same way and on the
same machine as above:

| Slice             | Measure                                     | Before  | After      |
| ----------------- | ------------------------------------------- | ------- | ---------- |
| S3 (#2706, #2730) | Cold open: input ready                      | 77 s    | 36 s       |
| S3                | Input ready after first geometry            | 38 s    | 0.17 s     |
| S4 (#2677)        | Warm reopen: first geometry                 | 51 s    | 1.6–2.1 s  |
| S4                | Warm reopen: input ready                    | 51 s    | 11.3 s     |
| S5 (#2736)        | Longest main-thread task as the model shows | 801 ms  | 156 ms     |
| S5                | Longest task in a cold open                 | 766 ms  | 413 ms     |
| S5                | Longest task in a warm reopen               | 928 ms  | 205–263 ms |
| S5                | Longest task in the project-card thumbnail  | 790 ms  | 169 ms     |
| S7 (#2731)        | Bodies named from their own product         | 0 of 25 | 25 of 25   |

S6 (#2674) shows the rebuild stage and body count while a project opens.
S2 stays deferred: the scene is far under its budget.

Acceptance:

- S3: input ready 0.17 s after first geometry, within the 15 s target.
- S4: a warm reopen shows geometry in about 2 s, within the 10 s target.
- S5: met while the model appears, but not for the whole open. The
  remaining cold-open task (413 ms) decodes the local backup, and the
  warm-reopen tasks (205–263 ms) are outside the preparation path.
- S7: no body falls back to "<file> — Body N". Six groups share a product
  name and are numbered "(2)", "(3)" and so on.

Follow-ups:

- The two remaining long tasks above: backup decode on a cold open, and the
  warm-reopen tasks.
- Show S7's structure-refusal advisory on every body of the import, not
  only the first.
- Compute body mass at document scale.
- Re-anchor `DISPLAY_MIN_LINEAR_DEFLECTION` to millimetres (cause 1): done.
  Metre and inch documents now mesh small bodies as millimetre ones do.
- Some meshes still skip S1's millimetre copy and tessellate at document
  scale: the union gate's retained closure mesh, the point-pattern mesh
  worker, section caps (`exact-section.ts`) and drawing tessellations
  (`exact-drawing-tessellation.ts`, `exact-drawing-section.ts`). The
  drawing and section paths also keep the document-unit chord floor, since
  they do not know the document's units.

## Causes

1. **Units scale the kernel's work.** `buildImportedStepFeature` scales
   every imported solid by `1 / millimetresPerUnit(document.units)`
   (`packages/kernel-adapter/src/exact-feature-builders.ts:758`). Remus
   tessellation and volume of thread geometry are not scale-invariant, so
   in a metre document each fastener costs about 30 times more. Separately,
   `DISPLAY_MIN_LINEAR_DEFLECTION` (`display-tessellation.ts:13`) is an
   absolute 1e-5 in document units. That is 10 µm in a metre document and
   0.25 µm in an inch document.
2. **No triangle budget.** The display chord is 2e-4 of each body's own
   extent (`display-tessellation.ts:12`). A 15 mm nut therefore gets the
   same relative detail as the whole base plate, and nothing limits a body's or a
   scene's triangle count.
3. **Analysis is complete before the sync resolves.** `prepareShapeMeasurement`
   already separates display geometry from the analysis jobs: exact volume
   (`exact.ts:6498`), imported-feature recognition and the opening
   inventory. But every body's jobs still run before the sync completes and
   the workspace accepts input. For a thread fastener that is about 22 s of
   volume plus 3–4 s of recognition. `reconcileVolume` already reads a
   mesh volume as a screen, so a cheap estimate is available.
4. **A restored session is all or nothing.** `exact-session-snapshot.ts`
   publishes nothing until the complete projection matches the captured
   signature, and measurements are recomputed. So a reopen skips replay
   but shows nothing for longer than a cold open does.
5. **Mesh preparation blocks the page.** `usePreparedBodies` prepares dense
   bodies synchronously on first open (`usePreparedBodies.ts:97`). It then
   structured-clones every mesh to the preparation worker under a 5 s
   timeout (`BODY_PREPARATION_TIMEOUT_MS`), and a timeout falls back to the
   main thread for the rest of the session.
6. **Open feedback.** The startup screen reads "Building the model" for
   about 100 s with no stage or body count, although the worker reports
   per-body progress. Afterwards the status line prints cumulative time
   (`rebuildProgressLabel.ts:26`), so "Body 17 completed in 199.1s" reads as
   a per-body time.
7. **Lost assembly names.** The structure reader refuses `MAPPED_ITEM`
   assemblies, which is how Shapr3D writes every multi-body export. The flat
   fallback then names every body after the file's first `PRODUCT`
   (`stepImportRun.ts:728`), giving "<name> — Body N" in one part. The
   History and Objects rows truncate to identical text.

## Plan

Each slice is one PR with its own measurement. Order follows impact per
unit of risk.

### S1. Unit-invariant import measurement (cause 1)

Tessellate and measure an imported STEP body at the translation's own
(source) scale, then scale the results: mesh positions by `s`, volume by
`s³`, bounds by `s`. Do this only while the body is the import's unmodified
output. The cached translation already holds the unscaled solids. Any
downstream modelling still uses the scaled solid, so the exact-result
contract is unchanged. Re-anchor `DISPLAY_MIN_LINEAR_DEFLECTION` to
millimetres, the same way the recognizer's margins take `millimetre`.

Acceptance: in this fixture class the metre document matches the mm
document within 10% in triangles, rebuild time and peak memory. Published
volume and bounds agree to the existing parity tolerances. A unit-conversion
parity test covers mm, m and in. Remus #2140 may make the workaround
unnecessary, so keep it behind one seam that can be deleted.

### S2. Display triangle budget (cause 2)

Add a per-body cap, starting at 250k triangles, and a scene budget at open,
starting at 3M. Coarsen the chord of any body over its share and refine it
on demand (zoom, selection, measurement) through the existing held-deflection
path (`heldDisplayDeflections`, `DISPLAY_DEFLECTION_HOLD_RATIO`). Thread
faces are the obvious candidate for a coarser angular deflection.

Acceptance:

- This fixture opens under 3M display triangles with no visible faceting on
  the large bodies.
- Picking and measurement still run on exact geometry.
- A viewport visual-regression capture shows no change for ordinary parts.

### S3. Analysis on demand (cause 3)

Resolve the sync once display geometry is published. Run exact volume,
recognition and the opening inventory per body when something asks for
them: the Inspector, mass readouts, an edit that needs recognition, or
export. Until then, publish the mesh volume as an explicit estimate. W01
already moved optional mass properties to Inspector demand; this extends
that to imported bodies. Keep the explicit-demand path exact. Any committed
edit that reads a volume must await the exact value.

Acceptance:

- On this fixture, input is ready within 15 s of first geometry.
- No consumer reads an estimate as exact; a type distinguishes the two.
- The H02 reload budgets in `perf-holder-reload.spec.ts` do not regress.

### S4. Progressive restore (cause 4)

Publish per-body display geometry from a restored session as each body is
projected, behind the same signature check, which can still refuse and
replay at the end. Persist measurements with the session, so a matching
restore does not recompute them. The 48 MiB session cap stays.

Acceptance: a warm reopen of this fixture shows geometry within 10 s, and
the session-integrity tests still refuse any mismatch.

### S5. Off-main-thread preparation (cause 5)

Never prepare a dense body on the main thread. Send meshes to the
preparation worker as transferable buffers rather than structured clones,
in chunks, and show bodies as their chunks return. Replace the fixed 5 s
timeout with a per-chunk progress timeout. A slow but progressing worker
must not demote the whole session to main-thread preparation.

Acceptance: no main-thread task over 200 ms while this fixture opens, with
the GPU path (not SwiftShader).

### S6. Open feedback (cause 6)

Show the worker's stage and body count on the startup screen ("Translating
STEP", "Building body 7 of 25"), with elapsed time. Show per-body durations
in the status line, or label the cumulative figure as total.

Acceptance: covered by `WorkspaceLoading` and `rebuildProgressLabel` unit
tests. A copy review with U03.

### S7. Names for flat STEP imports (cause 7)

Until Remus #2141 lands, map each solid to its nearest `PRODUCT` through the
shape-representation relationships the flat read already parses, and fall
back to "<file> — Body N" only when none is found. Show the structure
refusal in the import's diagnostics, not only in the success text. Once the
structure reader accepts `MAPPED_ITEM`, the I02 hierarchy work applies
unchanged.

## Measurement

`test/e2e/perf-project-open.spec.ts` (`OZ_PERF=1 OZ_PERF_PROJECT=…`) already
records open timing for a local project file. Each slice records:

- `oz:model-visible` and `oz:input-ready`
- main-thread long tasks
- display triangles
- kernel memory

Record them for a cold open and a warm reopen on the RX 6600 class, plus one
constrained device (L02 iPad). The private fixture stays out of the
repository. A public stand-in is a Shapr3D or Onshape export of an
assembly with modelled-thread fasteners, such as the Remus test file
`shapr3d_walking_stick_foot.step`, scaled up by repetition and opened in a
metre document.

## Not in scope

- Multithreaded kernel work (W03).
- Raising the wasm32 memory ceiling. S1 and S2 bring this fixture to about
  half of it.
- Changing the import's exact geometry or the units model.
