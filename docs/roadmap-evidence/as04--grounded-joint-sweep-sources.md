---
row: AS04
---

Through motion says before Sweep that a joint grounded at both ends cannot
move (#2373): its ranges are listed but disabled with the reason, another
motion is picked in their place, and Sweep is disabled with the reason when
every motion is blocked; releasing an end restores the pick. The planner
refuses the same joint with that reason instead of "moves no part"
(`assemblySweepGroundedRefusal`). Evidence: `test/assembly-sweep-grounded.test.ts`
(a finite-range planar joint switching between two grounded ends and one)
and `AssemblyInterferenceSection.test.tsx`.
