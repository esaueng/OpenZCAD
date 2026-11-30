---
row: U13
---

Owner decision 5 (2026-11-30): a chosen segmented option is a solid accent fill with the on-accent label, not a tint, so every segmented control (Settings' choices, the phone's panel tabs and library shelves, the Build tools filter, the Assemble segments, the tool card submodes) marks its choice at 5.9:1 (light) and 6.3:1 (dark) against the default track, and 5.5:1 and 5.7:1 on the phone panel tabs' raised track, over WCAG 1.4.11's 3:1, where the tint stood at 1.2:1 and 1.4:1. The label holds 6.7:1 and 8.0:1 (`theme/contrast.test.ts`) and an item's count takes the label colour. The focus ring stays inside its item, in the label colour on a chosen one, and the swap no longer fades through a moment where the label does not read. `styles/primitivesContracts.test.ts` pins the accent selection, the inset ring and the absent fade. Other selected states keep the tint until slice 3.
