---
row: K01
---

A face the kernel refuses to measure no longer stops a document from opening. Since [esaueng/remus#2854](https://github.com/esaueng/remus/pull/2854) (2026.3.35) Remus refuses the area of a torus face whose hole winds a full period, where it used to return a wrong one: for the issue-1244 torus ∩ holed block, 169.18 mm² against a correct 369.464 mm². That one refusal rejected the whole sync. The face is now published without geometry and every other face and body as before, on a fresh sync, a cold reload, a restored session and a geometry preview. A WASM trap, a cancelled build and an invalid handle still fail the sync (`test/unmeasurable-face-publication.test.ts`). Still open in Remus: measuring that face.
