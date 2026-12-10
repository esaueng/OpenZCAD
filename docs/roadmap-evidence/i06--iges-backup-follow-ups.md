---
row: I06
---

IGES backup follow-ups (#2430): a source shared by a native STEP import and an IGES import keeps its `translatedFrom` label in either visit order, and several IGES names for one source are listed in an additive `translatedFrom.sourceNames`; the export notice reads the backup's own sources, so an IGES import kept only in a save state is named; invalid base64 in a source or archived file is reported as that import's or file's damage; a duplicate renames a legacy `plate.igs` STEP archive to `plate.igs.step`; the native macOS Open Model picker takes `.igs`/`.iges`; File › Export project closes the menu so its notice is readable (`projectBackupTransfer.test.ts`, `projectBackupExport.test.ts`, `imported-source-duplication.test.ts`, `desktopBridge.test.ts`, `TopBar.test.tsx`).
