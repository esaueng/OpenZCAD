---
row: H02
---

Closing a saved project now lets the next rebuild run while the session
module loads. A completed edit can still be captured after an older write
settles. A recovery copy cannot authorize a close capture for the original
project. In Chromium 159 the [close probe](test/e2e/perf-session-close.spec.ts)
restored all 35 features on all three recent-edit reopens before and after
the change. Cold controls replayed all 35 and warm controls restored all 35.
