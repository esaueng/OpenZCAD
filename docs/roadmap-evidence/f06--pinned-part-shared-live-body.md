---
row: F06
---

A part pinned to another configuration row whose live body another assembly part also stands for (a body and its rigid copy joined, say) is drawn from its row on its own, under its own viewport id, while the other part keeps the active row's body; before, the row's body replaced the shared one for both. A row that shows nothing for the pinned part no longer hides the body the other part shows. An export, which writes that body once, refuses a pinned part drawn from its row in that case, naming it and the parts sharing its body, even where the model hides the body, rather than write its row's geometry for both or leave the part out unsaid. Parts that share a body and are drawn alike (the same row body, or nothing) still decide it together as before, and a GIF or WebM capture poses each part under the id it is drawn under (#2808, `componentRowDraw.test.ts`, `assemblyViewport.test.ts`, `test/assembly-export-placement.test.ts`).
