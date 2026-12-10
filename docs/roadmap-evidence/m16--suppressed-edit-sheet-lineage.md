---
row: M16
---

The flat-pattern change list (`changedBy`) and the workspace's sheet lookup for a body follow the sheet through a manually suppressed later edit (and, for `changedBy`, a failed one) under that edit's result id, by the build's pass-through rule `featureReplacedInputBody`, so an edit of a suppressed Hole's result still finds its sheet and is still listed (`test/sheet-metal-flat-pattern.test.ts`, #2419).
