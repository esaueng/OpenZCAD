---
row: U12
---

The TestFlight release path now builds and verifies its Web resources in a
secretless Ubuntu job, transfers only a commit-bound regular-file resource
artifact, and signs from a fresh environment-protected macOS checkout. The
signing job runs no dependency installation, pnpm cache, web build, shell build
phase or package plugin; it verifies and stages the inert resource tree before
Apple credentials exist, then archives with `SKIP_PREPARE=1`. Boundary tests
cover modified files, extra top-level data, symlinks, executable files and a
mismatched commit (`testflight-artifact.test.ts`, `security-workflow.test.ts`).
