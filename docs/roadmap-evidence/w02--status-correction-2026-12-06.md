---
row: W02
state: Partial
---

Status correction (2026-12-06 ledger review): Revalidate → Partial. The row calls for checkpoint/restore and handle-retirement qualification, with ceilings and long-session retention documented. The [cache retention contract](docs/history-cache-retention.md) records ownership and retirement evidence. `test/bounded-history-cache.test.ts` covers byte-budget refusal, repeated edits and fresh-build equivalence. Total WASM high-water accounting, broader mixed-session retention and bounded command-log growth that preserves replay, history and reconciliation remain open.
