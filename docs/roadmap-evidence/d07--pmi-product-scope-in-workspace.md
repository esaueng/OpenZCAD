---
row: D07
---

Objects and the viewport show a resolved model frame that AP242 would leave
out because Objects folders or assembly parts write its datum on another
product: the row reads "(not in AP242)", the editor names the datum and both
bodies, the datum menu marks letters on another part, and the viewport card
is dashed (`modelPmiProducts`, #2262; `test/model-pmi-integrity.test.ts`
checks the workspace state against the export, `PmiRows.test.tsx`).
