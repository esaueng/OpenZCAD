---
row: AS09
---

Slice 3, first part: a planar four-bar or slider-crank in Assemble moves as one loop from a drag on a fixed-axis joint, a joint slider or a typed value (`driveLoop`, `apps/web/src/lib/assembly/loopDrive.ts`). Every loop joint moves through the edit layer and commits as one undo step. A gesture holds the last closed pose at a toggle or limit and recovers in reverse. An unreachable typed value is refused without change. A loop whose saved values close it shows as solved rather than "not solved", and a file is never rewritten on open. `apps/web/src/lib/assembly/loopDrive.test.ts` covers continuous turns and axis reversal, a reach-bound stop with oscillation, a follower's limit and its release, cancel, typed refusal, single-undo commit with reopen on both branches, an open legacy loop, and drag anchoring. The scissor lift, redundant and conflicting constraints remain for the rest of slice 3.
