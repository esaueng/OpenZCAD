---
row: U09
---

Edited face sets replace their saved references (#3245, #3264, PR #3278):
schema v174 lets a Shell or Draft face set keep a lineage reference for each
named face beside unnamed ones, and an in-place edit of a Shell, Draft, Hole
or Thicken that re-picks a face without one clears the saved reference, so
Edit Shell takes an unnamed opening beside a named one and a clicked face is
never bound through another face's lineage. A v173 client would reopen such
a set without a renamed named face, so it refuses the document. Regression
evidence: `apps/web/src/lib/inPlace/editFaceReferences.test.ts` (the #3245
duct elbow, a named opening kept through an upstream edit, and the #3264
hash swap for each of Shell, Draft, Thicken and Hole, matched against the
feature made afresh on the clicked face), `modelingOperationsEdit.test.ts`,
`inPlace/edit.test.ts` and `test/command-system.test.ts`.
