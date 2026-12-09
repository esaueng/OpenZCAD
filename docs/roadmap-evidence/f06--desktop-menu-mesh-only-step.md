---
row: F06
---

The macOS File menu's Export STEP… follows the web STEP and IGES rule: the desktop app holds the kernel's plan of the export on screen and turns the native item off (a `set_menu_item_enabled` shell command limited to that item) for a mesh reference alone, a previewed version or an empty scope (`desktopBridge.test.ts`, #2459).
