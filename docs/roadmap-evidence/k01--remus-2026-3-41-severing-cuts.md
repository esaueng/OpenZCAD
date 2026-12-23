---
row: K01
---

Remus 2026.3.41 builds the severing cylinder cuts that [esaueng/remus#2786](https://github.com/esaueng/remus/issues/2786) refused (fixed by remus#2891). A 60 × 18 × 24 box cut by an r 11, 12, 13, 14 or 16 cylinder whose cap is coplanar with the box's bottom face now leaves two exact ends. Each radius, with r 10, is held to the closed-form volume, whole cylinder walls of the tool's radius, two separate pieces and material probes on both sides of each wall (`packages/kernel-adapter/src/exact-boolean-refusal.test.ts`). This closes the regression recorded for 2026.3.25; Remus 2026.3.33 and 2026.3.40 both fail the five radii.
