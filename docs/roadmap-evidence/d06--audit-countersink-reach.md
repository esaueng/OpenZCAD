---
row: D06
---

The Dimension Check reads a countersunk hole as its callout does (#3049): it
passes the body's mesh to the callout's countersink reading (#2842) and tries
every rim of the hole's size on the axis, so a hole ends where material first
crosses its bore. A Ø6 × 8 countersunk hole over a separate coaxial Ø6 × 4
bore from below is 8 deep in the check, not `THRU`, and its callout states
the depth from where the countersink opens to the floor. Evidence:
`test/hole-callout-countersink-reach.test.ts`.
