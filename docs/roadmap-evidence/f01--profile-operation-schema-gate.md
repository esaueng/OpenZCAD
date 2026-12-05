---
row: F01
---

Revolve, Sweep and Loft require schema v165 for stored `operation` and
`targetBodyId` fields, including feature edits, command replay and saved
undo/redo history. Older standalone features retain their original data.
Regression coverage is in `test/profile-operation-inference.test.ts`.
