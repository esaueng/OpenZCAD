---
row: W01
---

The [STEP workspace probe](docs/browser-test-suites.md#step-import-save-and-reopen-with-a-repository-fixture)
tracks exact display, input readiness, local transaction completion and reopen
on the synthetic holder. The viewer filters a smaller studio environment and
gives pending local saves priority over background shader preparation
(`ModelViewer.lifecycle.test.tsx`, `interactionShaderWarmup.test.ts`).
First STEP imports start validation worker loading during inspection.
The geometry worker streams the core WASM binary alongside the adapter
JavaScript and records first-ready timings for both resources. The mesh
worker loads only its reader and dependencies.
[Holder and grid probes](docs/cad-operation-performance.md#drilled-holder-and-grid-preview)
cover aligned holder cuts, pre-fuse validation and reuse of translated rectangular
grid intersections (`growing-holder-union-fast-path.test.ts`,
`union-connectivity.test.ts`, `grid-overlap-classes.test.ts`).
