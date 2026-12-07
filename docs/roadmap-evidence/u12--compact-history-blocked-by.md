---
row: U12
---

The phone History list shows a blocked step's `blocked by #N` badge, as the regular History has since PR #2803: the badge selects the step that failed first and scrolls to it without leaving the sheet, and the row's spoken status names it. In both lists, the badge and the History details' Show button now clear a find filter that hides that step before they scroll to it, as Show latest and the repair chip do (`CompactHistoryList.test.tsx`, `HistoryPanel.test.tsx`, `FeatureHistoryPanel.test.tsx`).
