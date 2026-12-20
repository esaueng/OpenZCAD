---
row: M02
---

Edit Path Pattern reopens Start on the end the saved start stands at: a pattern saved with Other end reopens as Other end, and applying the shown choice leaves the stored path, and so the geometry, unchanged. Start always names an end as it stands (the one nearer the original, or the other) rather than flipping the saved start, and until the path reads the stored start holds (`apps/web/src/lib/inPlace/tools.test.ts`, `apps/web/src/lib/inPlace/edit.test.ts`, `apps/web/src/hooks/useInPlaceCommand.test.tsx`, #2127).
