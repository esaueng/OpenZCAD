# In-app simulation (L16)

Status: design for [ROADMAP L16](../../ROADMAP.md#l16). Written 2026-12-25.
Delivery status lives in the roadmap row and its evidence fragments, not here.

**Nothing here has started, and no slice starts before the
[start gate](#start-gate) is met.** Meeting the gate makes L16 selectable; it
does not move it ahead of the lanes in the
[delivery order](../../ROADMAP.md#delivery-order).

## Decision

OpenZCAD gets a first-party **Simulate** workspace that runs
[OpenFEA](https://github.com/esaueng/OpenFEA)'s solver in the browser, on the
exact model. This replaces the scope L16 carried from 2026-11-15, which was
export to external solvers with "No in-app solver".

The reason is the edit loop. With a hand-off, every dimension change means
exporting again and possibly picking the loaded faces again. In the app, loads
and supports are stored on verified face references, so an edited model can be
solved again as it stands.

Three choices follow from it:

1. **Built in first, extension API later.** Simulation needs document content,
   undo, sync, encryption, face references, a workspace mode and result
   drawing. An extension API wide enough for that, designed before anything
   used it, would be a guess that then has to stay stable. The page also holds
   decrypted models and keys and runs no third-party script except Turnstile
   ([`_headers`](../../apps/web/public/_headers),
   [ADR-024](../adrs/ADR-024-end-to-end-encrypted-projects.md)).
2. **OpenFEA stays the source of the solver.** OpenZCAD consumes one pinned
   package. It does not copy the code, and OpenFEA stays its own app.
3. **Remus is the only mesher shipped.** Gmsh is not added to OpenZCAD, not
   even for the time being. OpenFEA may keep it in tests as a reference.

## Start gate

Work can start when all of these are true on the `main` branches of OpenFEA and
Remus. Meeting only some of them is not enough:

- OpenFEA builds its volume meshes with Remus, for every fixture in its STEP
  corpus, and its solver validation cases pass on those meshes.
- OpenFEA's production bundle no longer contains Gmsh.
- The mesher is a published Remus package that can be pinned to an immutable
  commit, as `remus-wasm` and `remus-wasm-io` are.

On 2026-12-25 OpenFEA `main` (`1d7ef48`) meshes with Gmsh, and Remus `main`
(`0fe94c39f`) has no volume mesher.

## What OpenZCAD needs from the mesher

| Need                                                                                                        | Why                                                                              |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Reads a body from the kernel's arena document codec ([ADR-023](../adrs/ADR-023-remus-translator-module.md)) | No STEP round trip between the model and its mesh                                |
| Every boundary triangle names its source face                                                               | Loads and supports land by identity. OpenFEA matches faces by position today     |
| 10-node tetrahedra with mid-side nodes on curved surfaces                                                   | OpenFEA's default element                                                        |
| Global size, size per face, and refinement by curvature                                                     | The mesh controls OpenFEA already offers                                         |
| A node budget, cancellation, and a typed refusal below a quality floor                                      | A bad mesh must not reach the solver                                             |
| The same mesh for the same body and settings                                                                | Results can be compared and tested                                               |
| Works single-threaded and without `eval`                                                                    | The app is not cross-origin isolated, and its CSP allows only `wasm-unsafe-eval` |
| Its own lazily loaded module with its own size budget                                                       | It must not use the [kernel size budget](../kernel-wasm-size-policy.md)          |

## Evidence so far

A throwaway test on 2026-12-25 ran two parts from OpenZCAD `6cab502af` through
OpenFEA's own mesh and solve packages. It still used Gmsh, on STEP that Remus
exported. It shows that the pieces fit. It does not qualify them on real parts.

| Check                                                                               | Result                                                                                       |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Aluminium beam, 200 × 20 × 20 mm, fixed at one end, 1,000 N across the other (Node) | 2.906 mm at the tip; beam theory with shear gives 2.925 mm. Reaction 1,000.0 N               |
| Time for that beam, 2,358 ten-node elements (Node)                                  | 0.7 s to mesh, 0.5 s to solve                                                                |
| Block with fillets, 13 faces (Node)                                                 | All 13 OpenZCAD faces found on the mesh                                                      |
| Gmsh build that OpenFEA uses, served with OpenZCAD's headers                        | Never finishes loading in Chromium or WebKit: it needs shared memory. Firefox was not tested |
| Size of that build                                                                  | 41 MB, 11.6 MB gzipped                                                                       |

Gmsh is also GPL-2.0-or-later, which is a licence risk for the iPad and iPhone
app.

## Design

### Document

- A new section holds the **studies**: type, bodies, material per body,
  supports, loads and mesh settings. It is canonical content like drawing
  sheets. It changes only through `study.*` commands, which validate, undo,
  save, replay and sync like any other, and it stays out of the geometry
  rebuild key.
- Supports and loads name faces by schema-v5 lineage references. A reference
  that no longer resolves marks its item broken until it is picked again or
  deleted. Nothing is rebound to a nearby face.
- Meshes and results are derived. They are never in the document, the sync
  payload or a share link. The device keeps them under a storage limit.
- A result carries the fingerprint of the model, study and engine version that
  produced it. When any of them changes, the result reads as **stale**, as a
  drawing sheet does. A stale result is never shown as current.
- Materials gain Young's modulus, Poisson's ratio, yield strength, expansion
  and conductivity, each with its source. This builds on F02, which still has
  to move the density choice from browser storage into the document. F02 keeps
  its own schedule.
- The section needs a schema version. Claim the next free one when the work
  starts.

### Runtime

- Meshing and solving run in their own lazily loaded worker, so a solve never
  blocks modeling. The geometry worker supplies the exact body.
- The first version runs on one thread. Threads need cross-origin isolation,
  which needs its own ADR
  ([threading assessment](../cad-threading-assessment.md)).
- A model past the solver's memory limit is refused before the solve, with the
  size that would fit.

### Engine package

OpenFEA's solver, study and material packages are about 33,000 lines without
tests and use neither React nor the DOM, so they can be shared as they are.
They are not published today. OpenFEA publishes them as one versioned package,
and OpenZCAD pins it the way it pins Remus. The interface is written new, in
OpenZCAD's design and on its existing viewport.

### Wording

Results help compare designs. They are not certified analysis. Each result
states its assumptions, its mesh quality and how far to trust it, as OpenFEA
does now.

## Slices

Each is its own pull request or short series, in this order, after the gate.

| Slice             | Delivers                                                                                                | Done when                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Engine package | OpenFEA's packages published as one pinned dependency                                                   | OpenZCAD CI solves the beam above and a filleted part from OpenZCAD bodies, within a stated tolerance of theory or a reference                                   |
| B. Material data  | Elastic and strength values per body, in the document                                                   | They save, sync, undo and convert units; a missing value stops a solve and says which one                                                                        |
| C. Study setup    | Simulate mode: supports and loads on faces                                                              | A dimension edit keeps every resolvable pick, and a lost face shows as broken                                                                                    |
| D. Static stress  | Mesh, solve and show stress, movement and safety factor for one body                                    | Results match OpenFEA for the same study, go stale on an edit, and cancel cleanly on desktop, iPad and iPhone                                                    |
| E. More studies   | Vibration, buckling, heat, contact between bodies, load cases                                           | Each ships with a published or closed-form case in CI                                                                                                            |
| F. Hand-off       | The export from the original L16 scope: STEP with named faces, materials and units for external solvers | The file reopens with its named faces, materials and units intact, and the [exchange loss contract](../exchange-loss-contract.md) lists anything it cannot carry |

The original scope also planned to show result fields imported from external
solvers. That is dropped, because the app shows its own results. Bringing it
back needs its own roadmap row.

## Later: an extension API

Users extend OpenZCAD today with custom-feature scripts ([L15](../scripting.md))
and the agent bridge ([L14](l14-agent-api-design.md)). A wider API, with
third-party panels in a sandbox that use the agent bridge's scopes, should come
out of what slices C and D turn out to need. It is not part of L16. It needs
its own roadmap row, an ADR for the sandbox, and a review of App Store rule 4.7
for the iPad and iPhone app.

## To settle before slice C

- Whether share links show a study's setup, or leave studies out as this plan
  assumes for results.
- How a study follows configurations (F06): one result per row, or the active
  row only.
- How much storage results may use, and what is dropped first.
