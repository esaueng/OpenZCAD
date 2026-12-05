---
row: U12
---

Touch drag in the library (#2726): a card held still for 500 ms lifts, and
the finger then drags it as the mouse does, through the same `useTileReorder`
engine. It reorders with live reflow and auto-scroll, rests on a project to
make a folder, and drops into a folder or Pinned. On a phone the hold still
picks the card, and the pick gives way once the card moves. A touch that moves
before the hold stays a scroll or a swipe, and the page holds still under a
lifted card. A second finger, `pointercancel` or the app going to the
background puts the order back. Gating is the mouse's `canReorder`. Evidence:
`useTileReorder.test.tsx`, `StartScreen.compact.test.tsx`, and
`test/e2e/touch-tile-reorder.spec.ts` at phone (compact) and tablet sizes:
reorder kept after a reload, a folder made by resting, and an ordinary swipe
scrolling.
