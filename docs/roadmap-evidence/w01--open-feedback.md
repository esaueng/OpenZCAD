---
row: W01
---

Large-step open feedback (S6 in `docs/plans/large-step-project-plan-2026-12-03.md`):
the startup screen names the worker's stage and count ("Loading imported
files", "Building feature 7 of 25", "Measuring body 7 of 25") instead of a
bare "Building the model", with elapsed time beside the slow-build hint; the
status line labels its time as the whole rebuild's ("· 199.1s total") rather
than a body's (`rebuildProgressLabel.test.ts`, `StartupScreen.test.tsx`,
`WorkspaceLoading.test.tsx`, `useGeometryWorker.test.tsx`).
