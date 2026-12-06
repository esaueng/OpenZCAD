---
row: I02
---

STEP import discloses semantic PMI it leaves out (#2264): the Remus structure reader builds solids and the product tree but reads no datum, tolerance or dimension and reports none, so the import worker counts the datum features, geometric tolerances and semantic dimensions the file declares (`stepSemanticPmi` in `@openzcad/io-step`, skipping the decode for a file without any) and the import's status says, as a warning, that they were not imported and remain only in the stored source. Carrying supported entries onto their recovered part faces stays open. Evidence: `step-semantic-pmi.test.ts` (complex instances, typed values, strings and comments) and the two-part AP242 round trip in `step-structure-import.test.ts` (four face usages out, geometry and folders in, no PMI in the document or its AP242 re-export, and the warning naming two datum features and two geometric tolerances).
