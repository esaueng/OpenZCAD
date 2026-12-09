---
row: L01
---

A Settings session read that is still on its way when startup's check gives
up as "unavailable" now signs the account in when it answers, instead of being
discarded by startup's key-session block (#2938). Startup still blocks keys
and fences every operation begun before its answer; only that no-information
block is followed, while a sign-out, account switch, another tab's notice or a
definite signed-out answer since the read began still discards it. Regression
coverage in `apps/web/src/lib/e2ee/keySession.test.ts` (a session read in
flight across startup's unavailable answer).
