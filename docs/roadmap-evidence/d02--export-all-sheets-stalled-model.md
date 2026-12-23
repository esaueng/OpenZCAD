---
row: D02
---

Fixes #3000: Export all sheets PDF no longer waits for ever on a live model that will never finish building. The geometry worker now says when the live model is stalled, giving the reason: a rebuild failed and no retry is scheduled, a build that waited for a font or a source ran out of timed retries while online with no font face still loading, or a draft display's refinement failed twice. Each stall is tagged with the broadcast it belongs to, so a stall from an earlier broadcast is never applied to a later re-sync. The hook adds a geometry worker that is out of restarts and exposes the stall; `lib/liveStall.ts` reads it for a document. Draw's batch stops on it at once, naming the reason, and a sheet's own export shows the same reason. A pending model that can still finish (a restore after a reload, a timed retry, the connection coming back) is still waited for (`useGeometryWorker.test.tsx`, `geometryWorker.test.ts`, `DrawingWorkspace.test.tsx`).
