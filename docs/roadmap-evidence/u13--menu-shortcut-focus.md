---
row: U13
---

A keyboard shortcut that closes the Display or Standard views menu leaves the keyboard on the button that opened it. With Tab on one of the menu's items, G, S or a view's number closed the menu and took the focused item with it, so the next Tab started from the top of the page. Focus moves only when it was inside the menu, as the rail's own More menu already did: a shortcut pressed from elsewhere, or a press on something else, leaves it where it is. The same holds on Build's viewer bar and on the bar of View, Tweak and Assemble (`DisplayModeMenu.test.tsx`, `ViewModeBar.test.tsx`, `ViewerToolbar.test.tsx`, `test/e2e/keyboard-focus-recovery.spec.ts`).
