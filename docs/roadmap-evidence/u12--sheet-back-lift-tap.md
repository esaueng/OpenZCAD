---
row: U12
---

The compact sheet's Back goes back on the lift of the tap right after a flick,
which Chromium on Linux and ChromeOS sends without a click (#3064); an edge
swipe begun on Back takes its press over, so one gesture pops one page
(`useLiftTaps` in `apps/web/src/components/compact/liftTaps.ts`,
`BottomSheet.test.tsx`, `compact-draw.spec.ts`).
