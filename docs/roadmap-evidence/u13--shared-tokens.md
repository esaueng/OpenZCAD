---
row: U13
state: Partial
---

Slice 1, shared tokens: the compact palette (warm near-neutral surfaces separated by tone and soft shadow, the softened signal, add and cut hues, tinted-fill selection), its shadows, two weights and sentence-case eyebrows move from `[data-shell='compact']` to `:root` and its light and system blocks, so iPad and desktop paint the phone's palette. The regular radius scale goes from 2/3/4/4 to 6/8/12/16 px; desktop type sizes stay. The compact block keeps only its rounder radii (8/12/16/24) and larger type, and no shell may re-declare a colour, shadow, weight or eyebrow token (`theme/compactTokens.test.ts`, which also admits the coming `[data-shell='medium']`). `theme/contrast.test.ts` holds the shared palette to the stricter compact checks (dim text 4.5:1, text on a selected row, the cut hue) in both themes. Remaining on-scale literal radii moved onto tokens, the boot `theme-color` and manifest follow the new ground, and the scrollbar thumb draws from the strong border now that the hairline is nearly transparent. Supersedes U12 slice 14.
