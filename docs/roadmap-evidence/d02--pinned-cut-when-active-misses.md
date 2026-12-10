---
row: D02
---

A section whose plane misses every body of the active configuration, but whose parts are all pinned and cut completely in their own configurations' builds, is drawn from those cuts; the kernel now marks a miss (`missed`) apart from a failed cut, and a failed active cut, a section that cuts nothing, or a body left to the active configuration's missed cut still refuses (`sectionViewCut.test.ts`, `DrawingWorkspace.pinnedRows.test.tsx`, `drawing-sections.test.ts`, `configuration-row-consumers.test.ts`, #2900).
