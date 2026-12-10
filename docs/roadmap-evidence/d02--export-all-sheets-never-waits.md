---
row: D02
---

Fixes #2855: Export all sheets PDF no longer hangs on "Preparing sheet N of M". A batch waits on another configuration's build only while that build has actually been requested. An out-of-date sheet whose body was deleted, or a host that builds no other configuration, requests none. So the batch now writes the sheet's kept drawing, or stops at once and names the reason. A sheet removed mid-export stops it as changed, instead of leaving it on "Saving drawing PDF…". A parts list whose configurations could not be loaded (their chunk failed) stops the export with that reason instead of waiting for a check that is not running. A row request that a Strict Mode replay aborts is asked for again, instead of loading for ever. The batch step now runs after every commit and settles each step once. It used to run only when its inputs changed, so a render React bailed out of could take in a sheet's settling without stepping the batch (`DrawingWorkspace.pinnedRows.test.tsx`).
