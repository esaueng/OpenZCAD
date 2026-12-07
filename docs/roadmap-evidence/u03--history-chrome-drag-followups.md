---
row: U03
---

Face-drag chrome follow-ups to PR #2780: History's last settled repair verdict and row warnings are held by the workspace for the document revision they settled on (`historySettledFor`), so closing and reopening or moving History while a refused drag frame is held keeps them instead of going blank until the preview ends, and a revision rebuilt while History was closed never shows the earlier one's warnings; a typed cylinder size the kernel refuses at commit no longer hides the selection name's size, which reads the unchanged committed size, while a released drag's refusal still holds the hand's size (`sizeHeldByHand`, `typed`) (`ModelPanel.test.tsx`, `HistoryPanel.test.tsx`, `machine.test.ts`).
