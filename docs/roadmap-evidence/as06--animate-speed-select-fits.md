---
row: AS06
---

The Animate row's Playback and Speed selects keep the width of their longest choice, so "Normal · 1.5 s" shows whole next to Play, and the row wraps where the joint's details have no room for all three (#2317). Test: each select measured against its own natural width, and kept inside the details, at 1280 × 800 and 820 × 1180 (`test/e2e/assembly-joint-fields.spec.ts`).
