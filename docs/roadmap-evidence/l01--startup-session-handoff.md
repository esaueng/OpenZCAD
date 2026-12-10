---
row: L01
---

Startup's late "unavailable" session answer no longer overwrites a session
another read (Settings' refresh, a sign-in) confirmed while startup's check
was out: startup leaves that session, its keys, account listing and
organization mirror standing, and adds this device's rows only to a shelf no
listing has replaced (#2799). Regression coverage in
`apps/web/src/lib/accountSession.test.ts` (startup session hand-off).
