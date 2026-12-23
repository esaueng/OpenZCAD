---
row: U05
---

A command's Reset in Settings › Controls › Keyboard no longer drops it to
Unassigned when another command now holds one of its defaults: it refuses by
name ("F is already Front view. Remove it there first."), keeps the command's
current keys and its Reset button, and restores the default once the key is
freed (`KeymapEditor.test.tsx`, #2149).
