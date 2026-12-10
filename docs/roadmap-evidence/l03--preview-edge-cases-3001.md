---
row: L03
---

Saved-version preview edge cases (#3001): closing a preview over a project with no pose to go back to fits the project instead of leaving the version's framing; a version whose every body the project hides waits to be fitted until one is shown (`previewFitDue` in `apps/web/src/lib/saveStatePreview.ts`, `saveStatePreview.test.ts`); Objects tags folders and PMI annotations the previewed version lacks (`ObjectsPanel.folders.test.tsx`, `PmiRows.test.tsx`); and no export control says a project plan's note ahead of the preview refusal. The camera-motion, dense-body, late-viewer and deleted-row cases stay open on #3001.
