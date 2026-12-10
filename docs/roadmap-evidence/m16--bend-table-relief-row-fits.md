---
row: M16
---

The bend table gives each bend's relief its own row (the relief select, then its width and extension when overridden) under position, radius and K, and its rows wrap rather than scroll sideways, so every position and relief select shows its longest choice and arrow inside the panel (#2309). Test: a valid two-bend channel with an obround override, every select measured against its own natural width and the panel's visible inside, with no horizontal overflow, also after tabbing from K to the relief, at 1280 × 800 and 820 × 1180 (`test/e2e/sheet-metal-bend-panel-fit.spec.ts`).
