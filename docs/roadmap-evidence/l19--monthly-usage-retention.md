---
row: L19
---

Assistant usage carries current-month counters through account return under a
month-scoped keyed marker, with atomic consumption and expiry. Request metadata
cleanup follows the retry window, and stream diagnostics retain no output hashes
(`assistant-budget-retention.test.ts`, `assistant-credits.test.ts`,
`assistant.test.ts`).
