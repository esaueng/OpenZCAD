---
row: K10
---

An edit blocked on its missing target body follows the model while it is
open: resuming the body's feature unblocks it in place, and losing the body
blocks it, without reopening (`useInPlaceCommand.test.tsx`,
`test/e2e/chamfer-missing-body-edit.spec.ts`). Mirror
(`mirror_source_unavailable`), Split, Thicken, Solid offset, Scale, Rotate
about axis, every pattern, Gear teeth and Wrap open blocked the same way; a
Boolean keeps its re-pick but names the operand that is not built
(`editOperandMissingNotice`; `edit.test.ts`, `refusalLanguage.test.ts`).
A feature suppressed together with its body's feature, which never rebuilds
and so carries no typed record, reads the absence from the settled model
under the same code (`inPlaceEditUnbuiltTarget`; chamfer, mirror and union
cases in the same e2e spec).
