---
row: L11
---

Share's trust confirmation loads its own styles, names the invitation without
a broken sentence (J66 in `docs/reviews/design-review-2026-12-09.md`), shows
the contact code it asks the owner to compare, says it is working, and hides
the recovery key as it is typed, as every whole-key field now does. The CSS
coverage check also fails an element whose only stylesheet can be missing where
it renders (`test/css-class-coverage.test.ts`, `AuthorizeDialog.test.tsx`,
`encrypted-sharing.spec.ts`).
