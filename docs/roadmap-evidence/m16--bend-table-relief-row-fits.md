---
row: M16
---

The bend table gives each bend's relief its own rows (the relief select, then its width and extension when overridden) under position, radius and K, kept to the panel's right clear of the open Tools drawer, and its rows wrap rather than scroll sideways, so every position and relief select shows its longest choice and arrow inside the panel (#2309). Test: a valid two-bend channel with an obround override, every select measured against its own natural width and the panel's visible inside, with no horizontal overflow, also after tabbing from K to the relief, and the relief controls hit-tested under the open Tools drawer, at 1280 × 800 and 820 × 1180 with the model alone and with every panel docked (`test/e2e/sheet-metal-bend-panel-fit.spec.ts`).
