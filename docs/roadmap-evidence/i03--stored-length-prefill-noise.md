---
row: I03
---

A stored length reopened in its own unit drops the float noise of an earlier conversion: a millimetre sketch Distance entered as `1.5 in` reopens its editor on `38.1`, not `38.099999999999994`, while an untouched Enter still commits the stored number and fine numbers and expressions open as written (#2304; `apps/web/src/components/displayUnits.test.tsx`).
