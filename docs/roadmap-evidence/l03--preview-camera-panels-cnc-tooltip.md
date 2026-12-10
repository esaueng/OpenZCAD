---
row: L03
---

Saved-version preview follow-ups (#2431): a version saved in another stored unit opens fitted instead of clipped, and the project's held view comes back on close (`previewFitsView` in `apps/web/src/lib/saveStatePreview.ts`, a Fit requested from App when the viewport's unit changes; the browser check in `test/e2e/convert-stored-units.spec.ts` asserts the fitted 25.4× camera and an unchanged scale rule before any manual Fit); Objects and History (and the phone History) keep listing the project but head it with a note and tag every row the previewed version does not have (`previewedVersionContents`; `HistoryTimeline.test.tsx`, `ObjectsPanel.test.tsx`, `CompactHistoryList.test.tsx`); File › CNC DXF says why it is off, as Export mesh does (`TopBar.test.tsx`).
