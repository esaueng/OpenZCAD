---
row: W01
---

The [STEP workspace probe](docs/browser-test-suites.md#step-import-save-and-reopen-with-a-repository-fixture)
tracks exact display, input readiness, local transaction completion and reopen
on the synthetic holder. The viewer filters a smaller studio environment and
gives pending local saves priority over background shader preparation
(`ModelViewer.lifecycle.test.tsx`, `interactionShaderWarmup.test.ts`).
