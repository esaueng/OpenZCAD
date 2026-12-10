---
row: AS02
---

Cancelling a viewport drag with Escape or a browser pointer cancel now swaps the grabbing cursor for what the pointer hovers at once (grab over a draggable part, none over empty space), instead of holding it until the next pointer move (#2319). Test: `apps/web/src/components/viewer/assemblyViewport.test.ts`, "shows the hover cursor as soon as Escape or the browser cancels a drag (#2319)".
