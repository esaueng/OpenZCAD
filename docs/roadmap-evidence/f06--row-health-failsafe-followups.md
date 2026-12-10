---
row: F06
---

Row health's fail-safe follow-ups (#2550): a row whose check was still queued when someone else's job took the worker down is checked again once the worker is back instead of staying "Couldn't check" (once; a second such outage holds it), a background row job waits for the worker's messages again whenever another job ran since its last wait, so a cancel and the user's solve posted during a long export run first, and the configuration rows' chunk is retried at a fresh URL after a failed download (`configurationRowHealth.test.ts`, `geometryWorkerQueue.test.ts`, `staleChunk.test.ts`).
