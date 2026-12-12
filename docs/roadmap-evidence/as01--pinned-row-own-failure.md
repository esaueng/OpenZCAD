---
row: AS01
---

A part pinned to another configuration row takes its status from that row:
a row that built without the part names the feature that failed there
("Needs repair", even when the active row builds the part), and the part's
details say what its badge says (checking, not loaded, or the row's build
failure) instead of a stale source (`componentRowDraw.test.ts`,
`AssemblyPanel.test.tsx`, #3196).
