---
row: F06
---

A configuration row's background check starts only once the geometry worker has read every message the main thread posted before it (#2974). The worker used to wait one zero-delay timer for its waiting messages, and the HTML event loop may serve timers first; it now posts a read barrier that the main thread echoes on the same port, so a cancel of the check and the user's own request posted while the job before ran are always read first. Foreground work that arrives during the read runs at once, and the check reads again behind it (`geometryWorkerQueue.test.ts`, `geometryWorker.test.ts`, `useGeometryWorker.test.tsx`).
