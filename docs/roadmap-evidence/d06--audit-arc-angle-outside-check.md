---
row: D06
---

The Dimension Check no longer calls a resolved arc angle broken (#2288): an
arc-angle, three-point-angle or distance dimension that resolves against the
model is listed under Not checked as a kind the check does not read, and only
one whose reference fails to resolve still says it measures nothing. A
reference dimension of those kinds is not listed. Evidence:
`test/drawing-dimension-audit.test.ts`.
