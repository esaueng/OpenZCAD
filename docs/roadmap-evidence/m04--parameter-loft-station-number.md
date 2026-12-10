---
row: M04
---

A Parameters refusal names a loft station the way the Loft card does (#2329). The kernel counts loft sections from zero, so a guide that misses the middle of three stations reads "is not a vertex of section 1". The parameter path showed that raw text, which named the bottom station. It now shows the translated sentence ("does not meet section 2 at a corner") after the feature's name, and keeps the kernel's text under the status line's details. The same edits are refused. Evidence: `test/loft-connections.test.ts` (three stations on the real kernel, a guide edit that crosses the middle square's edge), `apps/web/src/lib/parameterEdit.test.ts` and `apps/web/src/hooks/useRefusalHarvest.test.tsx` (Save reproduction still offered beside the translated sentence).
