---
row: U03
---

Face-drag chrome follow-ups to PR #2780: History's last settled repair verdict and row warnings are held by the workspace for the document revision and geometry content they settled on (`historySettledFor`), so closing and reopening or moving History while a refused drag frame is held, or a draft display mesh refined during the preview, keeps them instead of going blank until the preview ends, and a revision rebuilt or a different document replaced at the same version while History was closed never shows the earlier one's warnings; a typed cylinder size the kernel refuses at commit no longer hides the selection name's size, which reads the unchanged committed size, even after a drag with the keypad open, while a released drag's refusal still holds the hand's size (`sizeHeldByHand`, the keypad commit's `typed` check) (`ModelPanel.test.tsx`, `HistoryPanel.test.tsx`, `machine.test.ts`).
