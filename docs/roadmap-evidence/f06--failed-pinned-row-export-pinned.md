---
row: F06
---

A pinned or named row whose feature fails is never exported without saying so (#2463): the filed zero-radius Cylinder beside a healthy Plate, with the Cylinder's part pinned to the failing row, writes the Plate alone to STEP and IGES and names the Cylinder, from the active row's export and from an export of that row, and the row's mesh scope and File › Export's row draw say the same; the Cylinder alone is refused with that reason (`test/export-plan-failures.test.ts`).
