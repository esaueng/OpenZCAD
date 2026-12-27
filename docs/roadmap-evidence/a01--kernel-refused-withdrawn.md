---
row: A01
---

2026-12-26: the `kernel_refused` event is withdrawn. Opted-in browsers sent it
although neither the consent text nor the privacy policy named it, and Glimpse
had not reviewed it (it stored nothing). The client, the relay and the
diagnostic report no longer accept it (`analytics.test.ts`,
`worker/glimpse.test.ts`); **Save reproduction** is unchanged
(`useRefusalHarvest.test.tsx`). [Conditions for bringing it
back](docs/glimpse.md#kernel-refusal-harvest-ws3).
