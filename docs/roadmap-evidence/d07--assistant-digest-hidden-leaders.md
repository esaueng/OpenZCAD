---
row: D07
---

The assistant's drawing digest reports annotations broken exactly as the
sheet shows them: a datum symbol or note whose leader edge its view no longer
draws reads `leader-hidden`, and a feature control frame citing that datum
reads `datum-broken`, instead of both reading as resolved. The workspace and
the digest share one resolution pipeline, `resolveDrawnSheetAnnotations`
(#3172; `drawing-assistant-operations.test.ts`).
