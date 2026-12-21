---
row: M05
---

Selecting a face of an imported STEP body reads the feature the kernel's
feature model finds there (holes, counterbores, countersinks, bosses,
pockets, slots, pads, fillets, chamfers). The Inspector shows its kind,
dimensions and whether the reading is exact. It changes one dimension or
deletes the feature through the persisted `edit-feature` direct edit, which
checks the reading again on every rebuild. Removing a feature whose faces
the defeaturer refuses falls back to the kernel's face-set delete. Tests:
`test/imported-feature-model.test.ts` covers the closed-form volumes of a
resized, reread and deleted blind hole and round, replay on a cold adapter,
stale readings, document validation, and the R10 pipe tee's fillet removed
to the sharp tee. `Inspector.test.tsx` covers the "feature model panel".
