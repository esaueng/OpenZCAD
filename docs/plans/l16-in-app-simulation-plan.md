# In-app simulation (L16)

Status: design for [ROADMAP L16](../../ROADMAP.md#l16). Written 2026-12-25,
corrected 2026-12-30, gate met 2027-01-02.
Delivery status lives in the roadmap row and its evidence fragments, not here.

**The [start gate](#start-gate) is met, and slice A is delivered.** That makes
L16 selectable; it does not move it ahead of the lanes in the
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
3. **OpenFEA's own mesher is the only one shipped.** It works on Remus geometry
   and lives in OpenFEA, not in the kernel
   ([OpenFEA #264](https://github.com/esaueng/OpenFEA/pull/264)). Gmsh is not
   added to OpenZCAD, not even for the time being. OpenFEA may keep it in tests
   as a reference.

## Start gate

Work could start when all of these were true on OpenFEA `main`. Meeting only
some of them was not enough:

- OpenFEA makes its volume meshes with its own mesher for every part on a
  **qualification list**, and its solver validation cases pass on those meshes.
  The list is committed in OpenFEA. It holds OpenFEA's STEP fixtures and bodies
  that OpenZCAD built, as arena documents: fillets, chamfers, lofts, sweeps,
  thin walls, cavities and a modeled thread. A part leaves the list only with a
  written reason, such as edges that do not lie on their faces.
  [`pnpm build:mesher-bodies`](../mesher-bodies.md) builds the OpenZCAD bodies.
- OpenFEA's production bundle no longer contains Gmsh.
- OpenFEA publishes the mesher and the solver as one package that can be pinned
  to an immutable commit, as `remus-wasm` is.

A throwaway test, as under [Evidence so far](#evidence-so-far), is not a slice
and does not wait for the gate.

All three are met since 2027-01-02. OpenFEA's app meshes with its own mesher,
which meshes the whole list. [#300](https://github.com/esaueng/OpenFEA/pull/300)
took Gmsh out of the bundle, and
[#303](https://github.com/esaueng/OpenFEA/pull/303) published the package. How
OpenZCAD pins it is in [Simulation engine](../simulation-engine.md).

## What OpenZCAD needs from the mesher

| Need                                                                                                                                                   | Why                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reads a body from the kernel's arena document codec ([ADR-023](../adrs/ADR-023-remus-translator-module.md)), written by the Remus commit OpenZCAD pins | No STEP round trip between the model and its mesh. The mesher builds its own copy of Remus, so the two commits differ                                     |
| Takes a body in the document's own unit                                                                                                                | Scaling a body leaves its tolerance stamps at the old size, which has made STEP exports refuse ([#2307](https://github.com/esaueng/OpenZCAD/issues/2307)) |
| Every boundary triangle names its source face, in the kernel's face order                                                                              | Loads and supports land by identity. OpenFEA matches faces by position today                                                                              |
| 10-node tetrahedra with mid-side nodes on curved surfaces                                                                                              | OpenFEA's default element                                                                                                                                 |
| Global size, size per face, and refinement by curvature                                                                                                | The mesh controls OpenFEA already offers                                                                                                                  |
| A node budget, cancellation, and a typed refusal below a quality floor, measured on the curved elements                                                | A bad mesh must not reach the solver, and mesher and solver must agree on what is bad                                                                     |
| Its accuracy figures for long thin parts (`twist`, `walls`, `panel`)                                                                                   | The mesh alone does not show how much too stiff they make a part, so the result has to say it                                                             |
| The same mesh for the same body and settings                                                                                                           | Results can be compared and tested                                                                                                                        |
| Works single-threaded and without `eval`                                                                                                               | The app is not cross-origin isolated, and its CSP allows only `wasm-unsafe-eval`                                                                          |
| Its own lazily loaded module with its own size budget                                                                                                  | It must not use the [kernel size budget](../kernel-wasm-size-policy.md)                                                                                   |

## Evidence so far

### 2027-01-02: the engine package

OpenFEA measured its package in a page without threads and without `eval`, on
Linux. A compact block with 243,603 unknowns took 5.4 s to solve in Chromium 156,
5.0 s in Firefox 162 and 4.7 s in WebKit 27.2. The 71 to 73 s below are not what
the package needs. Why that trial was so slow was not looked into. The memory in
a browser was not measured.

### 2026-12-30: OpenFEA's mesher in the browser

A throwaway test sent 26 bodies (21 shapes, two of them in several units) that
OpenZCAD `920e9fdcd` built through the mesher of
[OpenFEA #264](https://github.com/esaueng/OpenFEA/pull/264) (`e959bd6f`) and
OpenFEA's solver. The bodies went over as arena documents, with no STEP in
between. The page was served with the header block from OpenZCAD's
[`_headers`](../../apps/web/public/_headers), so it had one thread and no `eval`.
Nothing of it is in either app. Times are from a busy Apple Silicon Mac, so read
them as a guide.

| Check                                                                                                                 | Result                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bodies meshed: boxes, fillets, chamfers, lofts, a sweep with 902 faces, a thin tray, the demo parts, a modeled thread | 26 of 26, each in under 1 s except the thread (24 to 37 s)                                                                                                       |
| Mesher on Remus `0fe94c39f`, bodies from Remus `05e5bd2c0`                                                            | All read. Every face was found in its place, in the order OpenZCAD shows                                                                                         |
| Lowest quality of a curved element, by our own measure of what OpenFEA checks                                         | Two bodies are below the 0.05 that OpenFEA requires: the pipe flange demo (0.03, 2 elements) and the thread (0.01, 28 elements). OpenFEA would refuse both today |
| Beam below, modeled in mm, cm, inches and metres and meshed in that unit                                              | 2.902 mm at the tip in all four, within 0.01% of each other and 0.8% of theory. Reaction 1,000.0 N                                                               |
| Plate 200 × 100 × 4 mm with a 20 mm hole, 10,000 N along it, modeled in mm, inches and metres                         | Peak von Mises stress 79.1 to 79.8 MPa. The published factor for a flat plate (3.14) gives 78.4 MPa                                                              |
| Same beam and plate in Chromium 159 and desktop WebKit 27.2                                                           | Same results as in Node, to 12 digits or more                                                                                                                    |
| Compact block, 119,916 unknowns, one thread                                                                           | 18 to 19 s to solve in either browser                                                                                                                            |
| Compact block, 241,578 unknowns, one thread                                                                           | 71 to 73 s. The browser process reached at least 2.7 GB in Chromium and 3.2 GB in WebKit                                                                         |

Not tested: an iPad or iPhone, Firefox, bodies with several solids or cavities,
and loads on curved faces.

### 2026-12-25: Gmsh in Node

An earlier throwaway test ran two parts from OpenZCAD `6cab502af` through
OpenFEA's own mesh and solve packages. It still used Gmsh, on STEP that Remus
exported.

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

- A new section holds the **studies**: type, bodies, supports, loads and mesh
  settings. It is canonical content like drawing sheets. It changes only
  through `study.*` commands, which validate, undo, save, replay and sync like
  any other, and it stays out of the geometry rebuild key.
- Supports and loads name faces by schema-v5 lineage references. A reference
  that no longer resolves marks its item broken until it is picked again or
  deleted. Nothing is rebound to a nearby face.
- Meshes and results are derived. They are never in the document, the sync
  payload or a share link. The device keeps them under a storage limit.
- A result carries the fingerprint of the model, study and engine version that
  produced it. When any of them changes, the result reads as **stale**, as a
  drawing sheet does. A stale result is never shown as current.
- **The document owns the material, one per body.** A study reads it and never
  stores its own. The material column of a configuration (F06), which is one
  choice for the whole model today, replaces it while that row is active. The
  choice in browser storage goes away once F02 has moved it into the document.
  F02 keeps its own schedule and does not wait for the start gate.
- Materials gain Young's modulus, Poisson's ratio, yield strength, expansion
  and conductivity, each with its source.
- The section needs a schema version. Claim the next free one when the work
  starts.

### Runtime

- Meshing and solving run in their own lazily loaded worker, so a solve never
  blocks modeling. The geometry worker supplies the exact body.
- The first version runs on one thread. Threads need cross-origin isolation,
  which needs its own ADR
  ([threading assessment](../cad-threading-assessment.md)).
- A body is meshed in its document's unit. The nodes of the finished mesh are
  then converted to millimetres, which the solver works in. The body itself is
  never scaled.
- A model past the solver's memory limit is refused before the solve, with the
  size that would fit. **The solver's own limit does not protect iPads and
  iPhones:** Safari does not report memory, so OpenFEA assumes 8 GB and allows
  500,000 unknowns. OpenZCAD sets a fixed limit there, taken from solves on real
  devices. Until it has one, solving is offered on desktop only.
- A solve blocks its worker for seconds on a desktop, and longer on a slower
  device. So the app states the expected time before a solve and keeps the
  default mesh well below the limit.

### Engine package

OpenFEA's solver, study and material packages are about 33,000 lines without
tests and use neither React nor the DOM, so they can be shared as they are.
OpenFEA publishes them as one versioned package, and OpenZCAD
[pins it](../simulation-engine.md) the way it pins Remus. The interface is written new, in
OpenZCAD's design and on its existing viewport.

The mesher in that package is built with its own Remus commit, and OpenZCAD's
pin moved ten times in the two weeks before 2026-12-30. They do not have to match, but the mesher must
read what the pinned kernel writes. A CI check meshes a small set of bodies from
the current pin and compares their faces by name. It runs on every Remus update
and blocks one that the mesher cannot read.

### Wording

Results help compare designs. They are not certified analysis. Each result
states its assumptions, its mesh quality and how far to trust it, as OpenFEA
does now.

## Slices

Each is its own pull request or short series, in this order, after the gate.
Matching OpenFEA shows only that the parts are connected correctly, because it
is the same solver. Accuracy is always checked against theory or a published
case.

| Slice              | Delivers                                                                                                                 | Done when                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Engine package  | OpenFEA's packages published as one pinned dependency, and the CI check that the mesher reads the pinned kernel's bodies | OpenZCAD CI solves the beam in every document unit and the plate with a hole, both within 3% of theory, and finds every face of a filleted part                                        |
| B. Material data   | Elastic and strength values on the document's material of each body                                                      | They save, sync, undo and convert units; a configuration row can replace them; a missing value stops a solve and says which one                                                        |
| C. Study setup     | Simulate mode: supports and loads on faces                                                                               | A dimension edit keeps every resolvable pick, and a lost face shows as broken                                                                                                          |
| D1. Solve and show | Mesh, solve and show stress, movement and safety factor for one body, on desktop                                         | The plate's peak stress is within 3% of the published factor and gets no worse on a finer mesh; results match OpenFEA for the same study; the accuracy figures of the mesher are shown |
| D2. Daily use      | Stale results, cancel, storage limit, and iPad and iPhone with a fixed limit                                             | A result goes stale on an edit, a solve cancels cleanly, and the largest allowed model solves on the oldest iPad and iPhone that OpenZCAD supports without the page being closed       |
| E. More studies    | Vibration, buckling, heat, contact between bodies, load cases                                                            | Each ships with a published or closed-form case in CI                                                                                                                                  |
| F. Hand-off        | The export from the original L16 scope: STEP with named faces, materials and units for external solvers                  | The file reopens with its named faces, materials and units intact, and the [exchange loss contract](../exchange-loss-contract.md) lists anything it cannot carry                       |

The original scope also planned to show result fields imported from external
solvers. That is dropped, because the app shows its own results. Bringing it
back needs its own roadmap row.

## Later: an extension API

Users extend OpenZCAD today with custom-feature scripts ([L15](../scripting.md))
and the agent bridge ([L14](l14-agent-api-design.md)). A wider API, with
third-party panels in a sandbox that use the agent bridge's scopes, should come
out of what slices C, D1 and D2 turn out to need. It is not part of L16. It needs
its own roadmap row, an ADR for the sandbox, and a review of App Store rule 4.7
for the iPad and iPhone app.

## Settled for slice C

Decided 2027-01-02, as defaults that can still change:

- **Share links leave studies out**, as they leave results out. A visitor cannot
  solve one, and its loads say what the part is for. A copy of the project keeps
  them.
- **A study has one result, for the active configuration row (F06).** It reads
  that row's shape and material. Another row makes the result stale.
- **Results stay in memory in D1** and go when the project is closed. D2 keeps
  them on the device, at most 200 MB for all projects, and drops the result that
  was not looked at for the longest time first.

Two limits follow from how faces are stored:

- A project with studies does not convert its stored units (I03), as with
  drawings and PMI.
- A face that a cut divides in two has no name of its own in the kernel. A study
  finds it again only while its shape stays the same; after an edit to it, it has
  to be picked again.
