---
row: M06
---

A saved rib reopened from History commits a thickness or side edit again, and
choosing the closing side on a flipped rib clears its flag: `flip` is a
clearable rib key and an edit clears it only when one is stored (#2336;
`test/rib.test.ts` clearing a stored or absent flag and rebuilding the
restored gusset at 7 500 + 1 250 mm³, `apps/web/src/lib/inPlace/edit.test.ts`
editing a stored rib).
