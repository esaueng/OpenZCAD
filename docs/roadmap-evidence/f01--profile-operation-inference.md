---
row: F01
---

Revolve, Sweep and Loft use Extrude's exact overlap classifier and shared
operation disclosure. Creation proposes Add, Cut or New body. The card can
override that choice, and replay uses the stored operation and target. Schema
v161 adds those fields. Existing standalone features retain their original
behavior. For two-sided travel or when the starting direction is uncertain, including
smooth lofts and sampled sweeps, inference uses exact overlap and verified
contact with the attached face's body.
Coverage includes exact inference for all three features, legacy history,
edit and undo/redo in `test/profile-operation-inference.test.ts`, and the Loft
card journey in `test/e2e/exact-sweeps.spec.ts`. Start-from-plane and curved
to-face beyond cylinders remain.
