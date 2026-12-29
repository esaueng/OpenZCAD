---
row: L21
---

Live agent sessions process messages in order within per-connection count and
text storage limits. Disconnect releases waiting messages while the active
call finishes (`liveAgentConnections.test.ts`).
