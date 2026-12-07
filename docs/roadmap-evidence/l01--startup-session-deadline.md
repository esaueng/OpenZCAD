---
row: L01
---

A startup account-session check that never answers no longer holds the
Library: after 8 s the check is aborted and read as unreachable (never as
signed out), New project creates a device-only project, and the shelf keeps
rechecking the session in the background (#2408). Regression coverage in
`apps/web/src/lib/accountSession.test.ts` and the `@ci-smoke` case in
`test/e2e/new-project-startup.spec.ts`.
