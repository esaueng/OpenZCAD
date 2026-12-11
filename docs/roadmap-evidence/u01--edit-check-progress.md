---
row: U01
---

A direct edit whose exact check runs past 1.5 s shows an "Edit check" card with the elapsed time, what it waits on (a model rebuild still running), how many released edits wait behind it, and a Cancel that aborts the check and every queued release and keeps the model unchanged; past 30 s it says the check is slow (`EditCheckProgress.test.tsx`, `useDirectEditCommit.test.tsx`, `machine.test.ts`, `face-drag-continuity.spec.ts`).
