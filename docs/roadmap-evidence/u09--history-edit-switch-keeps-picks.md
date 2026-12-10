---
row: U09
---

Opening a History edit straight from another whose command picks the same
bodies (two Scale copies of one source) now selects the new command's picks,
as any other edit does (#3004). The selection mirroring keyed on the picked
body ids and document version only, so the row click's selection (nothing,
for a hidden copy) stayed through the edit and Done never moved it to the
rebuilt result. It now also runs for each new command session. Evidence:
`test/e2e/in-place-history-edit.spec.ts` (#3004 case).
