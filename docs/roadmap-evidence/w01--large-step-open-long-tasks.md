---
row: W01
---

Large STEP open, the long tasks left after S5: on a private 71 MB STEP-based
assembly project (desktop Radeon RX 6600 through ANGLE, three runs each,
medians), the longest main-thread task in a cold open fell from 424 ms to
175 ms and in a warm reopen from 191 ms to 136 ms; no task in either is over
200 ms. The 424 ms task was the page decoding the backup's STEP source again
(base64 and gzip) before storing it; the restore worker now hands over the
bytes it already decoded and verified (`projectBackupWorker.test.ts`,
`projectBackupTransfer.test.ts`). The others were style recalculations of
100-150 ms each, forced inside React commits: long compound-leading `:is()`
host lists in `on-state.css` and `primitives.css` could not be indexed or
Bloom-filtered, so every element tried each of them. A build step
(`apps/web/build/expandIsSelectors.ts`) writes them as plain selector lists
with each match's specificity unchanged; computed styles of every element
matched main in four states at desktop and phone widths, forced colors
included. The 175 ms cold-open task left is the project-card thumbnail
capture, unchanged.
