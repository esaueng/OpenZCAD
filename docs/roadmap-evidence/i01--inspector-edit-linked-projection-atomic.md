---
row: I01
---

Feature Inspector edits of a body that a linked-projection solid builds on are atomic: the stock Width edit that breaks a constrained projected profile, and the Transform tilt to exactly 90° that degenerates one link of a mixed sector boundary, are refused through the inspector's commit hook with the document, both solids and the all-bodies STEP unchanged, History as text refuses the same edits, and a document already holding the failure exports with the failed body named (`test/inspector-edit-linked-projection-atomic.test.ts`, #2253).
