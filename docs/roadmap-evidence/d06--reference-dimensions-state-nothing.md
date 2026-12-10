---
row: D06
---

Dimension Check no longer counts a reference dimension as stating a size or
position, so a requirement covered only by one is reported missing,
Auto-dimension still proposes it, and the driving dimension it adds is not
called a repeat (`drawing-auto-dimension.test.ts`, issue #2573).
