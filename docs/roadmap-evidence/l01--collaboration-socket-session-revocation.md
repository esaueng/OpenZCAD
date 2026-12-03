---
row: L01
---

Collaboration sockets end with their session (security fix after the #2587
review): every room ticket and socket carries the browser session or desktop
token hash that opened it, plaintext and encrypted rooms alike. Redemption
refuses a ticket whose session was signed out, expired, revoked, erased or
outside the iOS App Attest policy (the encrypted-write liveness predicate),
and an open socket is re-checked on each frame, before fan-out and where
queued work commits or sends content, at most every 20 s per session, then
closed with code 4401. The client renews once (a fresh native ticket, or a
browser session check) and asks to sign in only when that is refused.
Regression: `test/collaboration-session-revocation.test.ts`,
`apps/web/src/lib/useCollaborationSessionRenewal.test.tsx`.
