---
row: L01
---

Device-only projects stay on the device unless the user chooses the account:
Ctrl+S, File › Save revision and Save revision as… make a device save point
for a signed-in project the account does not hold, and only the labelled Save
to my account adopts it; the naming dialog states where the save point goes
(#2084). A signed-in Library CAD import (picker or drop) asks On this device
only or Save to my account before any project is made, with focus on the
device choice (#2099). A signed-out local project's sharing chip reads Not
shared instead of Offline (#2094). Regression coverage in
`SaveRevisionDialog.test.tsx`, `ImportStorageDialog.test.tsx`,
`TopBar.test.tsx`, `topBarPresentation.test.ts`, and the `@ci-smoke` browser
tests in `account-save-chip.spec.ts` and
`start-screen-import-rename.spec.ts`.
