---
row: AS02
---

Cancelling a viewport drag with Escape or a browser pointer cancel now swaps the grabbing cursor for what the pointer hovers at once (grab over a draggable part, none over empty space), and again once the restored pose is drawn, instead of holding it until the next pointer move (#2319). Tests: `apps/web/src/components/viewer/assemblyViewport.test.ts`, "shows the hover cursor as soon as Escape or the browser cancels a drag (#2319)" and "re-hovers a cancelled drag once the viewer draws the restored pose (#2319)".
