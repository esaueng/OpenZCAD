---
row: F06
---

A drawing sheet whose every view is pinned to a configuration, one of them the
active configuration, stays current when another configuration is made active
and goes out of date only when a configuration its views draw changes; a sheet
with a view on the model's configuration still goes out of date on the switch
(`DrawingWorkspace.pinnedRows.test.tsx`, issue #2435).
