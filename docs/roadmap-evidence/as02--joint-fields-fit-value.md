---
row: AS02
---

A joint's value and limit fields fit the value they show, its sign and every decimal (#2312): each field is as many `ch` wide as its formatted value in the mono face, never narrower than before, and the slider beside it gives up the room. Test: `-23.75`°, `22.125` mm and the distance limits measured against each field's content box at 1280 × 800 and 820 × 1180, and kept inside the joint's details (`test/e2e/assembly-joint-fields.spec.ts`).
