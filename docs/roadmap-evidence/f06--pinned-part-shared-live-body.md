---
row: F06
---

A part pinned to another configuration row whose live body another assembly part also stands for (a body and its rigid copy joined, say) is drawn from its row on its own, under its own viewport id, while the other part keeps the active row's body; before, the row's body replaced the shared one for both. A row that shows nothing for the pinned part no longer hides the body the other part shows. An export, which writes that body once, refuses the pinned part, naming it and the parts sharing its body, rather than write its row's geometry for both. Parts that share a body and all show the same row body still swap it as before (#2808, `componentRowDraw.test.ts`, `test/assembly-export-placement.test.ts`).
