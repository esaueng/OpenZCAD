---
row: M04
---

Hidden sweep edit drawn (#3024): an untouched Done chains a sampled sweep
saved before #2841, which changes its solid when its path was picked in the
wrong order, and with the body hidden its preview was hidden too, so the
change landed unseen. An open in-place edit now draws the bodies it rebuilds
even when they are hidden (`inPlaceEditDrawnHiddenBodyIds`); the Objects
panel still lists them hidden and they are hidden again when the edit ends.
Regression evidence: `apps/web/src/lib/inPlace/edit.test.ts` and
`test/e2e/profile-feature-edit.spec.ts` ("a hidden legacy sweep is drawn
while its untouched edit is open").
