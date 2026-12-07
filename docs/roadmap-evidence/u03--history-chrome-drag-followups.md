---
row: U03
---

Face-drag chrome follow-ups to PR #2780: History's last settled repair verdict and row warnings are held by the workspace (`useHistorySettled`), so closing and reopening or moving History while a refused drag frame is held keeps them instead of going blank until the preview ends; a typed cylinder size the kernel refuses at commit no longer hides the selection name's size, which reads the unchanged committed size (`sizeHeldByHand`, `refusedAtCommit`) (`ModelPanel.test.tsx`, `panelViews.test.ts`, `machine.test.ts`).
