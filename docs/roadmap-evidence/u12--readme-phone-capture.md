---
row: U12
---

The README shows the compact workspace (Mounting Bracket at 390×844, 2×),
captured with the other README images by `test/e2e/docs-captures.spec.ts`
(`OZ_CAPTURE=1`, #2653). Open question from that capture: a full-viewport
headless Chromium screenshot leaves the stage blank (the viewer background)
from x 8 to 382 px and y 52 to about 105 px, hiding the view cube's top, while
a smaller clip of the same frame shows the grid and the whole cube; it
survives a forced re-render. It needs a check on a real phone before it is
treated as a layout bug.
