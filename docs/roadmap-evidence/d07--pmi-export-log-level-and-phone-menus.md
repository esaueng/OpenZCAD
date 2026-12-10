---
row: D07
---

An AP242 export that leaves model PMI out (a frame naming a deleted datum) or writes it unchecked (Cylindricity on a freeform face) is logged at Warning level, from the same tone as its activity card (`exportOutcomeTone`), so Settings › Activity log's Warning filter finds it, also when it lands mid-rebuild; the PMI editor's menus fit their chosen value ("A (undeclared)", "Regardless of size") in the Objects dock of a 390×844 window, a value too long to sit beside its label going under it (`exportOutcomeTone.test.tsx`, `StatusActivityLog.test.tsx`, `test/e2e/model-pmi-phone.spec.ts`, #2444).
