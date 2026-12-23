---
row: H02
---

Direct edits checked at the rollback marker seed the next queued release.
The rollback checkpoint test requires one new operation and compares the
result with a cold rebuild. The commit hook checks feature order and undo.
