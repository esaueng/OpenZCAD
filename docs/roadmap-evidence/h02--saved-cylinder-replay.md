---
row: H02
---

Saved-model replay breaks nested worker timer chains at the same yield
boundaries and skips full measurements of non-cylindrical faces when checking
cylinder axes. In six alternating pairs per synthetic 35-feature model
(Chromium 159, Ryzen 9 5900XT, RTX 3090), median library click to an active
face-offset handle fell from 1,644 to 1,455 ms for a rounded lug with a boss
and 1,746 to 1,596 ms with a bore. The first accepted +2 mm offset frame
fell from 2,153 to 1,889 ms and 2,216 to 2,060 ms respectively. These were
cold replays with a saved display mesh. A stored boss session restored all
35 features on both builds. See `geometryYield.test.ts` and
`result-acceptance.test.ts`.
