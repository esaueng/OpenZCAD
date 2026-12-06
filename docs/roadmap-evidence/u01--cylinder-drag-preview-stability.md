---
row: U01
---

Cylinder radius drag keeps its preview on screen through its starting size: a drag crossing its original diameter showed the committed model, selection outline and all, for a whole rebuild while the label had moved on (`LivePreview.present`, `livePreview.test.ts`). A released radius or face drag no longer lights hover on the let-go preview while it is checked (`ModelViewer.lifecycle.test.tsx`), and the radius handle follows the pointer along its screen line instead of a press-time screen scale that drifted off the hand as the wall grew toward the camera (`pointerAxisTravel`, `screenDragAxis.test.ts`).
