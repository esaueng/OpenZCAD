---
row: I02
---

Large STEP import S7 recovers product names when a structure refusal sends an
ordinary import through the flat reader. The pinned Remus root order is matched
by numeric B-rep entity ID and checked against the unfiltered solid count.
Names follow representation and product links, with numbered repeats and
file-based labels for missing or ambiguous matches. The import records the
structure refusal in Diagnostics. Evidence includes synthetic metadata cases in
`test/step-flat-product-names.test.ts`, a real flat read with out-of-order
entity declarations in `test/step-structure-import.test.ts`, and the web
import-run naming regressions.
