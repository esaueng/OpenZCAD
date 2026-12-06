---
row: L01
---

The Library derives recovery copies from provenance recorded when the copy is
made, not from project names: a takeover or departure recovery copy is marked,
linked to its original and gathered under Needs attention, and a project
merely titled like a recovery copy stays ordinary (#2148, #2152). The link is kept on the device that made
the copy, under the ids the pair had then; saving either project to the
account drops the badge quietly (keeping it is a follow-up). Regression
coverage in `apps/web/src/lib/recoveryCopies.test.ts`,
`apps/web/src/components/StartScreen.test.tsx` and the takeover case in
`test/e2e/local-save-departure.spec.ts`.
