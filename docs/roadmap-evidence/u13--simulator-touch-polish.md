---
row: U13
---

On the iPhone 17 Pro Max simulator, closing History in landscape and
returning to portrait keeps the whole Mounting Bracket visible. The viewer
preserves a deliberate zoom or Fit unless rotation takes the entire model
offscreen. Fit leaves a small margin for touch gestures. On the 11-inch
iPad Pro simulator, the grid reaches the bottom edge and Undo stays in
place during Fillet. Both simulators ran iOS 27.2. Physical device sign-off
remains open.

`compact-panel-density.spec.ts` covers rotation, rapid reopening, Fit and
pinch zoom. Web tests cover camera requests, frame measurements, sheet
timing, touch instructions and iPad layout.
